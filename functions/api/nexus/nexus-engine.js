/**
 * NEXUS AI — inbuilt autonomous trading intelligence engine.
 *
 * This module is deterministic and self-contained. It uses NO external AI API,
 * no API key and no third-party model. It provides:
 *  - a rule-based command interpreter that turns natural-language-style
 *    instructions into structured trading tasks,
 *  - a statistical market intelligence engine over real Deriv ticks,
 *  - a candidate strategy generator,
 *  - ranking and honest "no trade justified" conclusions.
 *
 * All probabilities are statistical estimates from historical samples. They
 * are not predictions and never guarantee a result.
 */
import { baselineWinProbability, contractWins, extractDigitsAndPrices, wilsonInterval } from './backtest.js';
import { BARRIER_CONTRACTS, CONTRACT_TYPES, defaultEntryCondition, entryConditionMatches } from './strategy.js';

export const ENGINE_INFO = {
    provider: 'NEXUS AI',
    provider_id: 'nexus-inbuilt',
    api: 'Inbuilt deterministic statistical engine',
    engine: 'nexus-statistical-v1',
    external_ai: false,
};

export const SUPPORTED_COMMANDS = [
    'Analyse a market and find the strongest supported contract, for example "Analyse Volatility 75 and find the strongest Over strategy."',
    'Find the best market for a contract, for example "Find the best market for Under 7."',
    'Backtest a strategy on real historical ticks, for example "Backtest an Even strategy using 10,000 ticks."',
    'Compare and rank synthetic markets, for example "Compare all available synthetic markets and rank the strongest opportunities."',
    'Create a strategy, for example "Create a strategy that trades Over 2 and recovers with Under 7 after a loss."',
    'Start autonomous demo trading with risk limits, for example "Start autonomous demo trading with a maximum stake of $1 and a session loss limit of $10."',
    'Stop trading immediately. Pause the current session. Resume the session.',
    'Show me today’s performance. Explain why you selected this strategy.',
];

const MARKET_ALIASES = [
    { pattern: /\bvolatility\s*100\s*\(?1s\)?\b|\bvolatility\s*100\s*1s\b|\b1hz100v\b/i, symbol: '1HZ100V', label: 'Volatility 100 (1s)' },
    { pattern: /\bvolatility\s*75\s*\(?1s\)?\b|\bvolatility\s*75\s*1s\b|\b1hz75v\b/i, symbol: '1HZ75V', label: 'Volatility 75 (1s)' },
    { pattern: /\bvolatility\s*50\s*\(?1s\)?\b|\bvolatility\s*50\s*1s\b|\b1hz50v\b/i, symbol: '1HZ50V', label: 'Volatility 50 (1s)' },
    { pattern: /\bvolatility\s*25\s*\(?1s\)?\b|\bvolatility\s*25\s*1s\b|\b1hz25v\b/i, symbol: '1HZ25V', label: 'Volatility 25 (1s)' },
    { pattern: /\bvolatility\s*10\s*\(?1s\)?\b|\bvolatility\s*10\s*1s\b|\b1hz10v\b/i, symbol: '1HZ10V', label: 'Volatility 10 (1s)' },
    { pattern: /\bvolatility\s*100\b|\br_100\b/i, symbol: 'R_100', label: 'Volatility 100' },
    { pattern: /\bvolatility\s*75\b|\br_75\b/i, symbol: 'R_75', label: 'Volatility 75' },
    { pattern: /\bvolatility\s*50\b|\br_50\b/i, symbol: 'R_50', label: 'Volatility 50' },
    { pattern: /\bvolatility\s*25\b|\br_25\b/i, symbol: 'R_25', label: 'Volatility 25' },
    { pattern: /\bvolatility\s*10\b|\br_10\b/i, symbol: 'R_10', label: 'Volatility 10' },
    { pattern: /\bjump\s*100\b|\bjd100\b/i, symbol: 'JD100', label: 'Jump 100' },
    { pattern: /\bjump\s*75\b|\bjd75\b/i, symbol: 'JD75', label: 'Jump 75' },
    { pattern: /\bjump\s*50\b|\bjd50\b/i, symbol: 'JD50', label: 'Jump 50' },
    { pattern: /\bjump\s*25\b|\bjd25\b/i, symbol: 'JD25', label: 'Jump 25' },
    { pattern: /\bjump\s*10\b|\bjd10\b/i, symbol: 'JD10', label: 'Jump 10' },
    { pattern: /\bstep\s*index\b|\bstp\b/i, symbol: 'stpRNG', label: 'Step Index' },
    { pattern: /\bboom\s*1000\b|\bboom\s*1000n\b/i, symbol: 'BOOM1000', label: 'Boom 1000' },
    { pattern: /\bcrash\s*1000\b|\bcrash\s*500\b/i, symbol: 'CRASH500', label: 'Crash 500' },
];

/** Find a market alias or explicit Deriv symbol in free text. */
export const parseMarket = text => {
    const value = String(text || '');
    for (const alias of MARKET_ALIASES) {
        if (alias.pattern.test(value)) return { symbol: alias.symbol, label: alias.label };
    }
    const explicit = /\b([A-Z0-9]{2,12}_?[A-Z0-9]*)\b/.exec(value.toUpperCase());
    if (explicit && /^(R_|1HZ|JD|STP|BOOM|CRASH)/.test(explicit[1])) return { symbol: explicit[1], label: explicit[1] };
    return null;
};

/** Parse a digit/rise-fall contract phrase such as "Over 2", "Under 7", "Even", "Matches 5". */
export const parseContractPhrase = text => {
    const value = String(text || '').toLowerCase();
    const over = /\bover\s*([0-9])\b/.exec(value);
    if (over) return { contract_type: 'DIGITOVER', barrier: Number(over[1]) };
    const under = /\bunder\s*([0-9])\b/.exec(value);
    if (under) return { contract_type: 'DIGITUNDER', barrier: Number(under[1]) };
    if (/\bover\b/.test(value)) return { contract_type: 'DIGITOVER', barrier: null, open_barrier: true };
    if (/\bunder\b/.test(value)) return { contract_type: 'DIGITUNDER', barrier: null, open_barrier: true };
    const match = /\bmatches\s*([0-9])\b|\bdigit\s+match(?:es)?\s*([0-9])\b/.exec(value);
    if (match) return { contract_type: 'DIGITMATCH', barrier: Number(match[1] ?? match[2]) };
    const differ = /\bdiffers?\s*(?:from\s*)?([0-9])\b/.exec(value);
    if (differ) return { contract_type: 'DIGITDIFF', barrier: Number(differ[1]) };
    if (/\beven\b/.test(value)) return { contract_type: 'DIGITEVEN', barrier: null };
    if (/\bodd\b/.test(value)) return { contract_type: 'DIGITODD', barrier: null };
    if (/\brise\b|\bcall\b/.test(value)) return { contract_type: 'CALL', barrier: null };
    if (/\bfall\b|\bput\b/.test(value)) return { contract_type: 'PUT', barrier: null };
    return null;
};

export const contractLabel = (contract_type, barrier) => {
    if (contract_type === 'DIGITOVER') return `Over ${barrier}`;
    if (contract_type === 'DIGITUNDER') return `Under ${barrier}`;
    if (contract_type === 'DIGITMATCH') return `Matches ${barrier}`;
    if (contract_type === 'DIGITDIFF') return `Differs ${barrier}`;
    if (contract_type === 'DIGITEVEN') return 'Even';
    if (contract_type === 'DIGITODD') return 'Odd';
    if (contract_type === 'CALL') return 'Rise';
    if (contract_type === 'PUT') return 'Fall';
    return String(contract_type || '');
};

const parseNumber = (value, fallback = null) => {
    const number = Number(String(value).replace(/,/g, ''));
    return Number.isFinite(number) ? number : fallback;
};

const parseAmount = text => {
    const match = /\$\s*([0-9]+(?:\.[0-9]+)?)|([0-9]+(?:\.[0-9]+)?)\s*(?:usd|dollars?)\b/i.exec(text);
    return match ? parseNumber(match[1] ?? match[2]) : null;
};

/**
 * Interpret one instruction. Always returns a structured task. When the input
 * cannot be mapped to a supported task, the task is marked unsupported with
 * the exact information that is missing. Nothing is invented.
 */
export const interpretCommand = (input, options = {}) => {
    const instruction = String(input || '').trim();
    const text = instruction.toLowerCase();
    const base = {
        instruction,
        supported: false,
        intent: 'unsupported',
        label: 'Unsupported instruction',
        task: {},
        missing: [],
        explanation: '',
        requires_confirmation: false,
    };
    if (!instruction) {
        return { ...base, missing: ['an instruction'], explanation: 'Write an instruction first.' };
    }

    if (/\b(emergency\s+)?stop\b|\bhalt\b/i.test(text) && !/\bstop[\s-]?loss\b/i.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'stop_session',
            label: 'Stop autonomous trading now',
            task: { action: 'stop' },
            explanation: 'NEXUS will stop sending new purchases immediately and will keep monitoring any open contracts until settlement.',
        };
    }
    if (/\bpause\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'pause_session',
            label: 'Pause the current session',
            task: { action: 'pause' },
            explanation: 'NEXUS will block new entries and keep monitoring open contracts. You can resume later.',
        };
    }
    if (/\bresume\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'resume_session',
            label: 'Resume the paused session',
            task: { action: 'resume' },
            explanation: 'NEXUS will resume evaluating live ticks for the active session.',
        };
    }
    if (/\b(today.?s?\s+performance|show\s+(me\s+)?(my\s+)?performance|my\s+performance|trading\s+history|show.*trades|profit.*today|results?\s+today)\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'performance',
            label: 'Show recorded performance',
            task: { action: 'performance' },
            explanation: 'NEXUS will read today’s realised profit and loss, win/loss counts and recent trades from the account’s own database records.',
        };
    }
    if (/\bexplain\s+(why|the\s+selection|this\s+strategy)|\bwhy\s+(did|was|were)\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'explain_selection',
            label: 'Explain the selected strategy',
            task: { action: 'explain' },
            explanation: 'NEXUS will explain the latest strategy selection or rejection with the measured evidence, sample size and limits.',
        };
    }

    const contract = parseContractPhrase(text);
    const recovery_match = /\brecovers?\s*(?:with|using|by|to)?\s+(.+?)(?:\s+after\s+a\s+loss|\s+on\s+a\s+loss|$)/i.exec(instruction);
    const recovery = recovery_match ? parseContractPhrase(recovery_match[1]) : null;
    const market = parseMarket(instruction);
    const ticks_match = /([0-9][0-9,]*)\s*(?:historical\s+)?ticks?/i.exec(instruction);
    const requested_ticks = ticks_match ? parseNumber(ticks_match[1]) : null;

    // Start autonomous trading.
    if (/\b(start|begin|run|launch)\b/.test(text) && /\b(trad(e|ing)|session|autonomous|auto)\b/.test(text) && !/backtest/.test(text)) {
        const account_mode = /\breal\b/.test(text) ? 'real' : 'demo';
        const max_stake = /\bmaximum\s+stake\b[^\d$]*\$?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(instruction);
        const session_loss = /\b(?:session\s+)?(?:loss\s+limit|stop\s+loss|maximum\s+loss|max\s+loss)\b[^\d$]*\$?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(instruction);
        const initial = /\b(?:initial\s+stake|stake\s+of|stake)\b[^\d$]*\$?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(instruction);
        const profit = /\b(?:take\s+profit|target)\b[^\d$]*\$?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(instruction);
        const trades_match = /([0-9]+)\s+trades?\b/i.exec(instruction);
        return {
            ...base,
            supported: true,
            intent: 'start_session',
            label: 'Prepare an autonomous trading session',
            task: {
                action: 'start_session',
                account_mode,
                market: market?.symbol || null,
                contract,
                initial_stake: initial ? parseNumber(initial[1]) : null,
                max_stake: max_stake ? parseNumber(max_stake[1]) : null,
                stop_loss: session_loss ? parseNumber(session_loss[1]) : null,
                take_profit: profit ? parseNumber(profit[1]) : null,
                max_trades: trades_match ? parseNumber(trades_match[1]) : null,
            },
            requires_confirmation: true,
            explanation:
                account_mode === 'real'
                    ? 'NEXUS cannot start real-money trading from a sentence. It will prepare the settings for review. Real trading needs an explicit confirmation in the control panel.'
                    : 'NEXUS will prepare the demo session settings. Review the configuration and press Authorise to start. NEXUS never starts real-money trading from a sentence.',
        };
    }

    // Backtest.
    if (/\bbacktest\b|\btest\s+(this\s+|the\s+|an?\s+)?[a-z0-9 ]*strategy\b|\busing\s+[0-9,]+\s+ticks\b/.test(text)) {
        const missing = [];
        if (!contract) missing.push('a supported contract, for example Over 2, Under 7, Even, Odd, Matches 5 or Differs 5');
        if (!market && options.default_market) {
            // The caller may supply the currently selected market.
        }
        if (missing.length) {
            return {
                ...base,
                intent: 'backtest',
                label: 'Backtest a strategy',
                missing,
                explanation: `I cannot run this backtest yet. It needs ${missing.join(' and ')}.`,
            };
        }
        return {
            ...base,
            supported: true,
            intent: 'backtest',
            label: 'Backtest a strategy on real Deriv ticks',
            task: {
                action: 'backtest',
                market: market?.symbol || options.default_market || 'R_100',
                contract,
                tick_count: requested_ticks,
            },
            explanation: `NEXUS will fetch real Deriv ticks for ${market?.symbol || options.default_market || 'R_100'}, take the real payout from a Deriv proposal, split the ticks into a training window and an unseen validation window, and save the backtest.`,
        };
    }

    // Create strategy (possibly with a recovery contract).
    if (/\b(create|build|generate|make|develop|design)\b/.test(text) && /\b(strategy|rule)\b/.test(text)) {
        const missing = [];
        if (!contract) missing.push('a contract rule, for example Over 2, Under 7, Even or Odd');
        if (recovery_match && !recovery) missing.push('a supported recovery contract, for example Under 7');
        if (missing.length) {
            return {
                ...base,
                intent: 'create_strategy',
                label: 'Create a strategy',
                missing,
                explanation: `I cannot create this strategy yet. It needs ${missing.join(' and ')}.`,
            };
        }
        return {
            ...base,
            supported: true,
            intent: 'create_strategy',
            label: 'Create and validate a trading strategy',
            task: {
                action: 'create_strategy',
                market: market?.symbol || options.default_market || 'R_100',
                contract,
                recovery: recovery && recovery_match
                    ? { ...recovery, enabled: true, multiplier: 2, max_steps: 3 }
                    : null,
                tick_count: requested_ticks,
                with_recovery: Boolean(recovery_match),
            },
            explanation: `NEXUS will build a structured strategy: trade ${contractLabel(contract.contract_type, contract.barrier)}${
                recovery && recovery_match ? `, and after a loss recover with ${contractLabel(recovery.contract_type, recovery.barrier)} (optional, capped)` : ''
            }. Then it will backtest the strategy on real Deriv ticks and report the evidence. A new strategy is not approved until the unseen validation window passes.`,
        };
    }

    // Compare / rank markets.
    if (/\b(compare|rank)\b/.test(text) || /\bstrongest\s+opportunit/.test(text) || /\bbest\s+market\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'analyse_markets',
            label: market ? `Analyse ${market.symbol}` : 'Analyse and rank Deriv markets',
            task: {
                action: 'analyse_markets',
                market: market?.symbol || null,
                contract,
                tick_count: requested_ticks,
                compare: true,
            },
            explanation: contract
                ? `NEXUS will fetch real Deriv ticks and payouts, check which open markets support ${contractLabel(contract.contract_type, contract.barrier)}, and rank them by measured evidence against the random baseline. It will say clearly if no market shows justified evidence.`
                : 'NEXUS will fetch real Deriv ticks, inspect digit distributions and contract availability, and rank markets by measured evidence. It will say clearly if no market shows justified evidence.',
        };
    }

    // Analyse a market / find strongest strategy.
    if (/\b(analyse|analyze|scan|examine|find|look\s+at|evaluate|research)\b/.test(text)) {
        return {
            ...base,
            supported: true,
            intent: 'analyse_markets',
            label: market ? `Analyse ${market.symbol}` : 'Analyse Deriv markets',
            task: {
                action: 'analyse_markets',
                market: market?.symbol || null,
                contract,
                tick_count: requested_ticks,
                compare: false,
            },
            explanation: `NEXUS will fetch real Deriv ticks${market ? ` for ${market.symbol}` : ''}, compute the digit distribution, rolling frequencies, change detection, volatility and the historical win rate of ${
                contract ? contractLabel(contract.contract_type, contract.barrier) : 'supported contracts'
            } against the random baseline and the real payout.`,
        };
    }

    const missing = ['a supported task'];
    if (/\b(hi|hello|hey|help)\b/.test(text)) missing.shift();
    return {
        ...base,
        missing,
        explanation:
            'NEXUS is an inbuilt trading intelligence engine, not a general chatbot. It only acts on supported trading instructions. It cannot answer general questions or guess a task. Supported instructions: ' +
            SUPPORTED_COMMANDS.join(' '),
    };
};

/** Digit frequency and per-contract statistical analysis over real ticks. */
export const analyseTicks = ({ ticks, pip_size = 0.01, contract_type = null, barrier = null, payout_multiplier = null, recent_window = 200, duration_ticks = 1 }) => {
    const { digits, prices, epochs } = extractDigitsAndPrices(ticks, pip_size);
    const n = digits.length;
    const counts = new Array(10).fill(0);
    for (const digit of digits) counts[digit] += 1;
    const frequency = counts.map(count => (n ? round(count / n, 4) : 0));
    const recent = digits.slice(-recent_window);
    const recent_counts = new Array(10).fill(0);
    for (const digit of recent) recent_counts[digit] += 1;
    const recent_frequency = recent_counts.map(count => (recent.length ? round(count / recent.length, 4) : 0));
    const even = digits.filter(digit => digit % 2 === 0).length;
    const odd = n - even;

    // Uniformity chi-square (df = 9, 5% critical value 16.919).
    const expected = n / 10;
    const chi_square = expected > 0 ? counts.reduce((sum, count) => sum + ((count - expected) ** 2) / expected, 0) : 0;
    const uniformity = {
        chi_square: round(chi_square, 3),
        degrees_of_freedom: 9,
        critical_value_5pct: 16.919,
        deviates_from_uniform: n >= 100 && chi_square > 16.919,
        note: 'A high chi-square can be random variation. It is not a prediction.',
    };

    // Change detection: compare the recent window with the window just before it.
    const previous = digits.slice(-2 * recent_window, -recent_window);
    const previous_counts = new Array(10).fill(0);
    for (const digit of previous) previous_counts[digit] += 1;
    let change_stat = 0;
    if (previous.length >= 50 && recent.length >= 50) {
        for (let digit = 0; digit < 10; digit += 1) {
            const total = previous_counts[digit] + recent_counts[digit];
            if (total > 0) change_stat += ((recent_counts[digit] - previous_counts[digit]) ** 2) / total;
        }
    }
    const change_detection = {
        recent_window: recent.length,
        previous_window: previous.length,
        statistic: round(change_stat, 3),
        critical_value_5pct: 16.919,
        detected: previous.length >= 50 && recent.length >= 50 && change_stat > 16.919,
        note: 'Compares the last window with the one before it. A signal is not a prediction.',
    };

    // Volatility: standard deviation of tick-to-tick price changes.
    const changes = [];
    for (let i = 1; i < prices.length; i += 1) changes.push(prices[i] - prices[i - 1]);
    const mean_change = changes.length ? changes.reduce((sum, value) => sum + value, 0) / changes.length : 0;
    const variance = changes.length ? changes.reduce((sum, value) => sum + (value - mean_change) ** 2, 0) / changes.length : 0;
    const volatility = {
        mean_abs_change: changes.length ? round(changes.reduce((sum, value) => sum + Math.abs(value), 0) / changes.length, 6) : null,
        std_dev_change: changes.length ? round(Math.sqrt(variance), 6) : null,
        max_abs_change: changes.length ? round(Math.max(...changes.map(Math.abs)), 6) : null,
        note: 'Measured in price units of the symbol. It is not an annualised volatility.',
    };

    // Rolling probability estimates for a requested contract.
    const baseline = contract_type ? baselineWinProbability(contract_type, barrier) : null;
    let contract_study = null;
    if (contract_type) {
        const condition = defaultEntryCondition(contract_type, barrier);
        let entries = 0;
        let wins = 0;
        let recent_entries = 0;
        let recent_wins = 0;
        const recent_start = Math.max(0, n - recent_window);
        for (let i = 0; i < n - duration_ticks; i += 1) {
            const observation = { digit: digits[i], price: prices[i], prev_price: i > 0 ? prices[i - 1] : undefined };
            if (!entryConditionMatches(condition, observation)) continue;
            entries += 1;
            const win = contractWins({ contract_type, barrier, digits, prices, entry_index: i, exit_index: i + duration_ticks });
            if (win) wins += 1;
            if (i >= recent_start) {
                recent_entries += 1;
                if (win) recent_wins += 1;
            }
        }
        const empirical = entries > 0 ? wins / entries : null;
        const recent_empirical = recent_entries > 0 ? recent_wins / recent_entries : null;
        const interval = wilsonInterval(wins, entries);
        const payout = Number(payout_multiplier) > 1 ? Number(payout_multiplier) : null;
        const breakeven = payout ? 1 / payout : null;
        const expected_value = payout && empirical !== null ? empirical * (payout - 1) - (1 - empirical) : null;
        const baseline_ev = payout && baseline !== null ? baseline * (payout - 1) - (1 - baseline) : null;
        const edge = empirical !== null && baseline !== null ? empirical - baseline : null;
        let evidence = 'insufficient_data';
        if (entries >= 30 && payout) {
            if (empirical > baseline && interval.lower > breakeven) evidence = 'supported';
            else if (empirical <= baseline) evidence = 'no_edge';
            else evidence = 'unproven';
        } else if (entries >= 30 && !payout) {
            evidence = 'payout_unavailable';
        }
        contract_study = {
            contract_type,
            barrier,
            label: contractLabel(contract_type, barrier),
            entry_condition: condition,
            entries,
            wins,
            empirical_win_probability: empirical === null ? null : round(empirical, 4),
            recent_entries,
            recent_wins,
            recent_win_probability: recent_empirical === null ? null : round(recent_empirical, 4),
            random_baseline_win_probability: baseline === null ? null : round(baseline, 4),
            ci_lower: round(interval.lower, 4),
            ci_upper: round(interval.upper, 4),
            edge_vs_baseline: edge === null ? null : round(edge, 4),
            payout_multiplier: payout,
            breakeven_probability: breakeven === null ? null : round(breakeven, 4),
            expected_value_per_trade: expected_value === null ? null : round(expected_value, 4),
            baseline_ev_per_trade: baseline_ev === null ? null : round(baseline_ev, 4),
            evidence,
            sample_size: n,
            duration_ticks,
            caveat: 'Historical frequency and rolling probabilities are statistical estimates from this sample only. They are not predictions and do not guarantee future results.',
        };
    }

    const risk = (() => {
        if (!contract_study) return { level: 'unknown', note: 'Select a contract to assess risk.' };
        if (!contract_study.payout_multiplier) return { level: 'unknown', note: 'A real payout is needed before risk or expected value can be judged.' };
        if (!contract_study.expected_value_per_trade || contract_study.expected_value_per_trade <= 0) {
            return { level: 'high', note: 'Expected value per trade is not positive after the real payout. The random baseline already loses to the payout margin.' };
        }
        if (contract_study.evidence === 'supported') {
            return { level: 'measured_positive_but_risky', note: 'Measured historical expected value is positive with the 95% lower bound above break-even. This can disappear at any time. Use strict limits.' };
        }
        return { level: 'medium', note: 'Expected value looks positive in this sample but the evidence is not strong enough to approve the strategy.' };
    })();

    return {
        sample_size: n,
        latest_price: prices.length ? prices[prices.length - 1] : null,
        latest_digit: digits.length ? digits[digits.length - 1] : null,
        latest_epoch: [...epochs].reverse().find(value => value !== null) ?? null,
        recent_digits: digits.slice(-30),
        observation_window: {
            first_epoch: epochs.find(value => value !== null) ?? null,
            last_epoch: [...epochs].reverse().find(value => value !== null) ?? null,
        },
        digit_counts: counts,
        digit_frequency: frequency,
        digit_counts_recent: recent_counts,
        digit_frequency_recent: recent_frequency,
        even_fraction: n ? round(even / n, 4) : null,
        odd_fraction: n ? round(odd / n, 4) : null,
        uniformity,
        change_detection,
        volatility,
        contract_study,
        risk,
        baseline_note: 'On a fair 10-digit market each digit has a 10% probability. Historical frequency does not prove the next tick will follow it.',
    };
};

const round = (value, places = 4) => {
    if (!Number.isFinite(Number(value))) return null;
    const factor = 10 ** places;
    return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
};

/** Rank market analyses. Markets without measurable evidence are never promoted. */
export const rankAnalyses = analyses => {
    const scored = analyses.map(item => {
        const study = item.analysis?.contract_study;
        const score = study && study.evidence === 'supported' && study.edge_vs_baseline !== null ? study.ci_lower - study.random_baseline_win_probability : null;
        return { ...item, score };
    });
    const ranked = [...scored].sort((a, b) => {
        if (a.score === null && b.score === null) return 0;
        if (a.score === null) return 1;
        if (b.score === null) return -1;
        return b.score - a.score;
    });
    return {
        ranked,
        has_justified_opportunity: ranked.some(item => item.score !== null && item.score > 0),
    };
};

/** Build a complete strategy from supported rules. */
export const generateStrategy = ({ market, contract, recovery = null, initial_stake = 1, max_stake = 5, tick_count = 2000, risk_limits = {} }) => {
    const barrier = BARRIER_CONTRACTS.includes(contract.contract_type) ? contract.barrier : null;
    const label = contractLabel(contract.contract_type, barrier);
    const recovery_label = recovery ? contractLabel(recovery.contract_type, recovery.barrier) : null;
    return {
        name: `NEXUS ${market} ${label}${recovery_label ? ` + recover ${recovery_label}` : ''}`,
        description: `NEXUS generated strategy. Trades ${label} on ${market} at its default entry rule${
            recovery_label ? `, and after a loss switches to ${recovery_label} for up to 3 optional recovery steps` : ''
        }. It is tested on real Deriv ticks with the real payout and a separate unseen validation window.`,
        market,
        contract_type: contract.contract_type,
        barrier,
        entry_conditions: defaultEntryCondition(contract.contract_type, barrier),
        exit_conditions: { duration_ticks: 1 },
        stake_config: { initial_stake, max_stake },
        recovery_rules: recovery
            ? {
                  enabled: true,
                  multiplier: 2,
                  max_steps: 3,
                  contract_type: recovery.contract_type,
                  barrier: BARRIER_CONTRACTS.includes(recovery.contract_type) ? recovery.barrier : null,
                  entry_conditions: defaultEntryCondition(recovery.contract_type, recovery.barrier),
              }
            : { enabled: false, multiplier: 2, max_steps: 0 },
        risk_limits: {
            max_consecutive_losses: 5,
            max_trades_per_session: 20,
            max_open_contracts: 1,
            take_profit: 20,
            stop_loss: 20,
            max_daily_loss: 50,
            ...risk_limits,
        },
        evidence: {
            generated_by: ENGINE_INFO.engine,
            tick_count,
            rule_source: 'NEXUS rule-based strategy generator',
            recovery_note: recovery_label
                ? 'Recovery and recovery staking are optional and can lose rapidly. They are enabled only when the user keeps them enabled.'
                : null,
            warning: 'A generated strategy is a candidate only until an unseen validation window passes. It is not a promise of profit.',
        },
    };
};

/** Candidate digit contracts that NEXUS can evaluate with the current engine. */
export const CANDIDATE_CONTRACTS = () => {
    const list = [
        { contract_type: 'DIGITEVEN', barrier: null },
        { contract_type: 'DIGITODD', barrier: null },
    ];
    for (let barrier = 2; barrier <= 7; barrier += 1) {
        list.push({ contract_type: 'DIGITOVER', barrier }, { contract_type: 'DIGITUNDER', barrier });
    }
    for (let barrier = 0; barrier <= 9; barrier += 1) {
        list.push({ contract_type: 'DIGITMATCH', barrier }, { contract_type: 'DIGITDIFF', barrier });
    }
    return list;
};

/**
 * Find the digit contract with the highest historical edge above its random
 * baseline for one market. This is a screening step only: the chosen contract
 * still needs a real payout and an unseen-data backtest before it is approved.
 */
export const findStrongestContract = ({ ticks, pip_size = 0.01, supported = null, family = null }) => {
    const { digits, prices } = extractDigitsAndPrices(ticks, pip_size);
    const n = digits.length;
    if (n < 50) return null;
    let best = null;
    for (const candidate of CANDIDATE_CONTRACTS()) {
        if (supported && !supported.includes(candidate.contract_type)) continue;
        if (family && candidate.contract_type !== family) continue;
        const baseline = baselineWinProbability(candidate.contract_type, candidate.barrier);
        let entries = 0;
        let wins = 0;
        for (let i = 0; i < n - 1; i += 1) {
            // Screen on every tick. The default entry rule for these contracts
            // is the observed digit, so every tick is an entry.
            const digit = digits[i];
            const entry = candidate.contract_type;
            if (entry === 'DIGITOVER' && !(digit > candidate.barrier)) continue;
            if (entry === 'DIGITUNDER' && !(digit < candidate.barrier)) continue;
            if (entry === 'DIGITMATCH' && !(digit === candidate.barrier)) continue;
            if (entry === 'DIGITDIFF' && !(digit !== candidate.barrier)) continue;
            if (entry === 'DIGITEVEN' && !(digit % 2 === 0)) continue;
            if (entry === 'DIGITODD' && !(digit % 2 === 1)) continue;
            entries += 1;
            const win = contractWins({ contract_type: candidate.contract_type, barrier: candidate.barrier, digits, prices, entry_index: i, exit_index: i + 1 });
            if (win) wins += 1;
        }
        if (entries < 30) continue;
        const empirical = wins / entries;
        const edge = empirical - baseline;
        const scored = {
            contract: { contract_type: candidate.contract_type, barrier: candidate.barrier },
            label: contractLabel(candidate.contract_type, candidate.barrier),
            entries,
            wins,
            empirical_win_probability: round(empirical, 4),
            random_baseline_win_probability: round(baseline, 4),
            edge_vs_baseline: round(edge, 4),
            _raw_edge: edge,
        };
        if (!best || edge > best._raw_edge) {
            best = scored;
        }
    }
    if (!best) return null;
    delete best._raw_edge;
    return best;
};

/** Deterministic summary sentence helpers for the command response. */
export const describeContractStudy = study => {
    if (!study) return 'No contract was selected.';
    if (study.evidence === 'insufficient_data') {
        return `Only ${study.entries} matching entries were found in ${study.sample_size} ticks. At least 30 are needed before this contract can be judged.`;
    }
    if (study.evidence === 'payout_unavailable') {
        return `${study.entries} entries, historical win rate ${(study.empirical_win_probability * 100).toFixed(1)}% against a random baseline of ${(study.random_baseline_win_probability * 100).toFixed(1)}%. A real payout is required before any profitability statement.`;
    }
    const parts = [
        `${study.entries} entries in ${study.sample_size} ticks`,
        `historical win rate ${(study.empirical_win_probability * 100).toFixed(1)}% (95% range ${(study.ci_lower * 100).toFixed(1)}% to ${(study.ci_upper * 100).toFixed(1)}%)`,
        `random baseline ${(study.random_baseline_win_probability * 100).toFixed(1)}%`,
        `break-even at payout x${study.payout_multiplier} is ${(study.breakeven_probability * 100).toFixed(1)}%`,
        `expected value per trade ${study.expected_value_per_trade}`,
    ];
    if (study.evidence === 'supported') parts.push('The 95% lower bound is above break-even in this sample. This is historical evidence only, not a guarantee.');
    else if (study.evidence === 'unproven') parts.push('The sample does not clearly beat the payout margin, so NEXUS does not treat it as supported.');
    else parts.push('There is no measurable edge above the random baseline in this sample, so no trade is justified.');
    return parts.join('. ') + '.';
};

export const validateContract = contract => {
    if (!contract || typeof contract !== 'object') return false;
    if (!CONTRACT_TYPES.includes(contract.contract_type)) return false;
    if (BARRIER_CONTRACTS.includes(contract.contract_type)) {
        return Number.isInteger(contract.barrier) && contract.barrier >= 0 && contract.barrier <= 9;
    }
    return true;
};
