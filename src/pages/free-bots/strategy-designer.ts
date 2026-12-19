/**
 * Plain-English trading strategy designer for the Publish Bot page.
 *
 * The description is translated into structured, editable rules. The same
 * rules produce a readable summary, validation messages, a machine-readable
 * manifest and an executable Deriv DBot XML file (initial trade, stake,
 * duration and account currency). The manifest carries the recovery rule and
 * risk limits for the Davies execution engine and stores them as an XML
 * comment so Bot Builder can still open the file.
 */
import { buildDigitBotXml } from '@/pages/analysis-centre/analysis-utils';

export type TStrategySide = 'over' | 'under';

export type TStrategyRule = {
    side: TStrategySide;
    barrier: number;
};

export type TStrategyMarket = {
    symbol: string;
    name: string;
    market: string;
    submarket: string;
};

export type TExecutionSpeedMode = 'fast' | 'balanced' | 'conservative';

export const STRATEGY_MARKETS: TStrategyMarket[] = [
    { symbol: 'R_75', name: 'Volatility 75 Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_100', name: 'Volatility 100 Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_50', name: 'Volatility 50 Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_25', name: 'Volatility 25 Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: 'R_10', name: 'Volatility 10 Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ100V', name: 'Volatility 100 (1s) Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ75V', name: 'Volatility 75 (1s) Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ50V', name: 'Volatility 50 (1s) Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ25V', name: 'Volatility 25 (1s) Index', market: 'synthetic_index', submarket: 'random_index' },
    { symbol: '1HZ10V', name: 'Volatility 10 (1s) Index', market: 'synthetic_index', submarket: 'random_index' },
];

export const STRATEGY_CATEGORIES = [
    'Digit Over/Under Bots',
    'Even/Odd Bots',
    'Rise/Fall Bots',
    'Matches/Differs Bots',
    'Martingale Bots',
    'Scalping Bots',
    'Volatility Index Bots',
    'AI Trading Strategies',
    'Beginner Bots',
    'Advanced Bots',
    'Custom Strategies',
];

export type TStrategyDesign = {
    name: string;
    description: string;
    plain_english: string;
    category: string;
    markets: string[];
    contract_types: string[];
    risk: 'Low' | 'Medium' | 'High';
    version: string;
    changelog: string;
    license: string;
    redistribution: string;
    price_type: 'free' | 'paid';
    price: string;
    // Structured trading rules
    market: TStrategyMarket;
    initial: TStrategyRule;
    recovery: TStrategyRule | null;
    recovery_after_losses: number;
    duration_ticks: number;
    stake: number;
    take_profit: number;
    stop_loss: number;
    martingale_multiplier: number;
    max_recovery_steps: number;
    max_consecutive_losses: number;
    max_stake: number;
    max_total_exposure: number;
    session_minutes: number;
    execution_speed: TExecutionSpeedMode;
    publishing_preferences: {
        licence: string;
        redistribution: string;
        price_type: 'free' | 'paid';
        visibility: 'draft' | 'publish';
    };
};

export type TStrategyValidation = {
    ok: boolean;
    errors: string[];
    warnings: string[];
};

export type TStrategyManifest = {
    schema: 'davies-strategy/1';
    name: string;
    market: TStrategyMarket;
    entry: { rule: TStrategyRule; timing: 'next_tick'; duration_ticks: number };
    recovery: {
        rule: TStrategyRule | null;
        after_consecutive_losses: number;
        max_steps: number;
        martingale_multiplier: number;
    };
    risk: {
        stake: number;
        take_profit: number;
        stop_loss: number;
        max_consecutive_losses: number;
        max_stake: number;
        max_total_exposure: number;
        session_minutes: number;
        execution_speed: TExecutionSpeedMode;
    };
    contract_types: string[];
    version: string;
};

const DEFAULT_MARKET = STRATEGY_MARKETS[0];

const asNumber = (text: string | undefined, fallback: number): number => {
    if (text === undefined) return fallback;
    const value = Number(text);
    return Number.isFinite(value) ? value : fallback;
};

export const marketFromText = (text: string): TStrategyMarket => {
    const lower = text.toLowerCase();
    const by_name = STRATEGY_MARKETS.find(
        market => lower.includes(market.name.toLowerCase()) || new RegExp(`\\b${market.symbol}\\b`, 'i').test(text)
    );
    if (by_name) return by_name;
    // "Volatility 75" without the word Index, or without the symbol.
    const shorthand = /volatility\s*(100|75|50|25|10)(?:\s*\(?\s*1s\s*\)?)?/i.exec(text);
    if (shorthand) {
        const symbol = shorthand[2] ? `1HZ${shorthand[1]}V` : `R_${shorthand[1]}`;
        const found = STRATEGY_MARKETS.find(market => market.symbol === symbol);
        if (found) return found;
    }
    return DEFAULT_MARKET;
};

type TRuleMatch = { side: TStrategySide; barrier: number; index: number };

const findRules = (text: string): TRuleMatch[] => {
    const matches: TRuleMatch[] = [];
    const pattern = /\b(over|under)\s*([0-9])\b/gi;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text)) !== null) {
        matches.push({
            side: match[1].toLowerCase() as TStrategySide,
            barrier: Number(match[2]),
            index: match.index,
        });
    }
    return matches;
};

const pickRule = (text: string, pattern: RegExp): TStrategyRule | null => {
    const section = pattern.exec(text)?.[0];
    if (!section) return null;
    const inner = /\b(over|under)\s*([0-9])\b/i.exec(section);
    if (!inner) return null;
    return { side: inner[1].toLowerCase() as TStrategySide, barrier: Number(inner[2]) };
};

/**
 * Turn a plain-English strategy into structured rules.
 * Unknown phrases are kept in the description, and explicit conflicts are
 * reported by validateStrategy instead of being silently dropped.
 */
export const parseStrategyText = (
    text: string,
    base: Partial<TStrategyDesign> = {}
): TStrategyDesign => {
    const plain = String(text || '').trim();
    const market = marketFromText(plain);
    const initial =
        pickRule(plain, /(?:initial|first|start(?:ing)?)\s*(?:trade|entry|contract|order)?[^.\n|]*\b(?:over|under)\s*[0-9]\b/i) ??
        null;
    const recovery = pickRule(
        plain,
        /(?:if\s+(?:the\s+)?(?:trade\s+)?los(?:e|es)|after\s+(?:a\s+)?loss|on\s+(?:a\s+)?loss|recover(?:y)?|recover(?:ing)?)[^.\n|]*\b(?:over|under)\s*[0-9]\b/i
    );
    const all_rules = findRules(plain);
    const initial_rule: TStrategyRule = initial ?? (all_rules[0] ? { side: all_rules[0].side, barrier: all_rules[0].barrier } : { side: 'over', barrier: 2 });
    const recovery_index = recovery ? all_rules.findIndex(rule => rule.side === recovery.side && rule.barrier === recovery.barrier) : -1;
    const recovery_rule: TStrategyRule | null =
        recovery ?? (all_rules.length > 1 && all_rules[0] !== all_rules[all_rules.length - 1]
            ? (() => {
                  const other = all_rules.find((rule, index) => index > 0 && !(rule.side === initial_rule.side && rule.barrier === initial_rule.barrier));
                  return other ? { side: other.side, barrier: other.barrier } : null;
              })()
            : null);
    void recovery_index;

    const stake = asNumber(/stake\s*(?:of|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1], base.stake ?? 1);
    const duration = asNumber(/(?:duration\s*(?:of|:|=)?\s*)?([0-9]+)\s*ticks?/i.exec(plain)?.[1], base.duration_ticks ?? 1);
    const take_profit = asNumber(/(?:take\s*profit|tp)\s*(?:of|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1], base.take_profit ?? 5);
    const stop_loss = asNumber(/(?:stop\s*loss|sl)\s*(?:of|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1], base.stop_loss ?? 5);
    const multiplier = asNumber(
        /(?:martingale\s*)?multiplier\s*(?:of|:|=|x)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1] ??
            /(?:martingale)[^.\n]*?\bx\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1],
        base.martingale_multiplier ?? 2
    );
    const max_recovery_steps = asNumber(
        /(?:max(?:imum)?\s*(?:recovery\s*steps?|recoveries|martingale\s*(?:steps?|progression)))\s*(?:of|:|=)?\s*([0-9]+)/i.exec(plain)?.[1],
        base.max_recovery_steps ?? 3
    );
    const max_consecutive_losses = asNumber(
        /(?:max(?:imum)?\s*(?:consecutive\s*)?loss(?:es)?)\s*(?:of|:|=)?\s*([0-9]+)/i.exec(plain)?.[1],
        base.max_consecutive_losses ?? 3
    );
    const recovery_after_losses = Math.max(
        1,
        asNumber(/(?:after|every)\s+([0-9]+)\s+(?:consecutive\s+)?loss(?:es)?/i.exec(plain)?.[1], base.recovery_after_losses ?? 1)
    );
    const max_stake = Math.max(stake, asNumber(/(?:max(?:imum)?\s*stake)\s*(?:of|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1], base.max_stake ?? Math.max(stake, 10)));
    const max_total_exposure = Math.max(
        max_stake,
        asNumber(/(?:max(?:imum)?\s*(?:total\s*)?exposure)\s*(?:of|:|=)?\s*([0-9]+(?:\.[0-9]+)?)/i.exec(plain)?.[1], base.max_total_exposure ?? Math.max(stake * 10, 50))
    );
    const session_minutes = asNumber(/(?:session\s*(?:limit|time)?)\s*(?:of|:|=)?\s*([0-9]+)\s*min/i.exec(plain)?.[1], base.session_minutes ?? 60);
    const speed_match = /\b(fast|balanced|conservative)\b/i.exec(plain)?.[1]?.toLowerCase() as TExecutionSpeedMode | undefined;
    const has_recovery_text = /recover|if\s+the\s+trade\s+loses|after\s+(?:a\s+)?loss|on\s+loss/i.test(plain);

    const contract_type = initial_rule.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER';
    const risk: TStrategyDesign['risk'] =
        base.risk ?? (multiplier > 2.2 || max_recovery_steps > 5 ? 'High' : multiplier > 1.5 || max_recovery_steps > 2 ? 'Medium' : 'Low');

    return {
        name: base.name ?? 'SUPER OVER/UNDER BOT',
        description: base.description ?? plain,
        plain_english: plain,
        category: base.category ?? 'Digit Over/Under Bots',
        markets: base.markets ?? [market.name],
        contract_types: base.contract_types ?? [contract_type],
        risk,
        version: base.version ?? '1.0.0',
        changelog: base.changelog ?? 'First release.',
        license: base.license ?? 'MIT',
        redistribution: base.redistribution ?? 'allowed_with_attribution',
        price_type: base.price_type ?? 'free',
        price: base.price ?? '',
        market,
        initial: initial_rule,
        recovery: recovery_rule,
        recovery_after_losses,
        duration_ticks: Math.round(duration),
        stake,
        take_profit,
        stop_loss,
        martingale_multiplier: multiplier,
        max_recovery_steps: Math.round(max_recovery_steps),
        max_consecutive_losses: Math.round(max_consecutive_losses),
        max_stake,
        max_total_exposure,
        session_minutes: Math.round(session_minutes),
        execution_speed: speed_match ?? base.execution_speed ?? 'balanced',
        publishing_preferences: {
            licence: base.license ?? 'MIT',
            redistribution: base.redistribution ?? 'allowed_with_attribution',
            price_type: base.price_type ?? 'free',
            visibility: 'draft',
        },
        ...(has_recovery_text && !recovery_rule
            ? { description: `${base.description ?? plain}\n\nRecovery: no valid OVER/UNDER rule was found after the loss instruction.` }
            : {}),
    };
};

const UNSUPPORTED_CONDITION_PATTERNS: Array<{ pattern: RegExp; message: string }> = [
    {
        pattern: /\b(rsi|ema|sma|macd|bollinger|moving average|stochastic|indicator)\b/i,
        message: 'Indicator conditions (RSI, EMA, SMA, MACD, Bollinger) are not supported by this strategy designer. Use the Bot Builder blocks for indicators.',
    },
    {
        pattern: /\b(?:when|if)\s+(?:the\s+)?(?:last\s+)?digit\s+(?:is|=|equals|is\s+equal\s+to)\s+[0-9]\b/i,
        message: 'A "when the last digit is N" trigger is not supported. This designer enters on the next live tick after the market is selected. Use the Signal Scanner for digit triggers.',
    },
    {
        pattern: /\b(candle|news|economic calendar|time of day|session open)\b/i,
        message: 'Time, candle and news conditions are not supported by this strategy designer.',
    },
    {
        pattern: /\b(hedg(?:e|ing)|martingale\s+on\s+wins?|anti-?martingale)\b/i,
        message: 'Hedging and anti-martingale conditions are not supported. Recovery only increases the stake after losses.',
    },
    {
        pattern: /\b(accumulator|multiplier\s+contract|rise\/fall|higher\/lower|touch\/no\s*touch)\b/i,
        message: 'Only digit OVER and UNDER contracts are supported by this strategy designer. Choose another category or use the Bot Builder for other contract types.',
    },
];

const hasAtMostTwoDecimals = (value: number) => Math.abs(value * 100 - Math.round(value * 100)) < 1e-6;

export const validateStrategy = (design: TStrategyDesign): TStrategyValidation => {
    const errors: string[] = [];
    const warnings: string[] = [];
    const name = design.name.trim();
    if (name.length < 3) errors.push('The bot name must have at least 3 characters.');
    if (name.length > 80) errors.push('The bot name must be 80 characters or less.');
    if (design.description.trim().length < 20) errors.push('Write a description of at least 20 characters.');
    if (!design.plain_english.trim()) errors.push('Describe the strategy in plain English.');

    const market = STRATEGY_MARKETS.find(item => item.symbol === design.market.symbol);
    if (!market) errors.push('Choose a supported synthetic market.');
    if (!design.category || design.category.length > 80) errors.push('Choose a valid trading category.');

    const checkRule = (rule: TStrategyRule, label: string) => {
        if (!Number.isInteger(rule.barrier)) {
            errors.push(`${label} barrier must be a whole digit.`);
            return;
        }
        if (rule.side === 'over' && (rule.barrier < 0 || rule.barrier > 8)) {
            errors.push(`${label}: OVER barrier must be a digit from 0 to 8. OVER 9 can never win.`);
        }
        if (rule.side === 'under' && (rule.barrier < 1 || rule.barrier > 9)) {
            errors.push(`${label}: UNDER barrier must be a digit from 1 to 9. UNDER 0 can never win.`);
        }
    };
    checkRule(design.initial, 'Initial trade');
    if (design.recovery) checkRule(design.recovery, 'Recovery trade');
    if (!design.recovery) {
        const mentions_recovery = /recover|if\s+the\s+trade\s+loses|after\s+(?:a\s+)?loss/i.test(design.plain_english);
        if (mentions_recovery) {
            errors.push('You described a recovery after a loss, but no stable OVER or UNDER rule was found. Add a rule such as "recover using UNDER 7".');
        } else {
            warnings.push('No recovery rule is set. The bot will stop or repeat the initial rule after a loss as your limits allow.');
        }
    }
    if (design.initial.side === design.recovery?.side && design.initial.barrier === design.recovery?.barrier) {
        warnings.push('The recovery rule is the same as the initial rule. This is valid, but recovery then only changes the stake.');
    }
    if (!Number.isFinite(design.stake) || design.stake <= 0) errors.push('Stake must be greater than 0.');
    else {
        if (!hasAtMostTwoDecimals(design.stake)) errors.push('Use at most 2 decimal places for the stake.');
        if (design.stake > design.max_stake) errors.push('The initial stake is larger than the maximum stake.');
    }
    if (!Number.isInteger(design.duration_ticks) || design.duration_ticks < 1 || design.duration_ticks > 10) {
        errors.push('Duration must be a whole number of ticks from 1 to 10 for digit contracts.');
    }
    if (!Number.isFinite(design.take_profit) || design.take_profit < 0) errors.push('Take profit must be 0 or more.');
    if (!Number.isFinite(design.stop_loss) || design.stop_loss < 0) errors.push('Stop loss must be 0 or more.');
    if (design.take_profit <= 0 && design.stop_loss <= 0) warnings.push('Take profit and stop loss are both off. Only the loss and trade limits will stop the bot.');
    if (!Number.isFinite(design.martingale_multiplier) || design.martingale_multiplier <= 1) errors.push('Recovery multiplier must be greater than 1.');
    else if (design.martingale_multiplier > 3) errors.push('Recovery multiplier cannot be more than 3.');
    if (!Number.isInteger(design.max_recovery_steps) || design.max_recovery_steps < 1 || design.max_recovery_steps > 10) {
        errors.push('Maximum recovery steps must be a whole number from 1 to 10.');
    }
    if (!Number.isInteger(design.max_consecutive_losses) || design.max_consecutive_losses < 1 || design.max_consecutive_losses > 50) {
        errors.push('Maximum consecutive losses must be a whole number from 1 to 50.');
    }
    if (!Number.isInteger(design.recovery_after_losses) || design.recovery_after_losses < 1 || design.recovery_after_losses > design.max_consecutive_losses) {
        errors.push('Recovery can only start after a number of losses between 1 and the maximum consecutive losses.');
    }
    if (!Number.isFinite(design.max_stake) || design.max_stake <= 0) errors.push('Maximum stake must be greater than 0.');
    else if (Number.isFinite(design.stake) && design.max_stake < design.stake) errors.push('Maximum stake cannot be smaller than the initial stake.');
    const worst_stake = design.martingale_multiplier ** design.max_recovery_steps * design.stake;
    if (!design.martingale_multiplier || design.martingale_multiplier <= 1) {
        // Already reported above.
    } else if (Number.isFinite(worst_stake) && Number.isFinite(design.max_stake) && worst_stake > design.max_stake) {
        errors.push(
            `The last recovery stake (${worst_stake.toFixed(2)}) is above the maximum stake (${design.max_stake.toFixed(2)}). Reduce steps or multiplier, or raise the maximum stake.`
        );
    }
    if (!Number.isFinite(design.max_total_exposure) || design.max_total_exposure <= 0) errors.push('Maximum total exposure must be greater than 0.');
    else if (design.max_total_exposure < design.stake) errors.push('Maximum total exposure cannot be smaller than the initial stake.');
    if (!Number.isInteger(design.session_minutes) || design.session_minutes < 1 || design.session_minutes > 1440) {
        errors.push('Session limit must be a whole number of minutes from 1 to 1440.');
    }
    if (!['fast', 'balanced', 'conservative'].includes(design.execution_speed)) errors.push('Choose FAST, BALANCED or CONSERVATIVE execution speed.');
    if (design.risk !== 'High' && (design.martingale_multiplier > 2 || design.max_recovery_steps > 3)) {
        warnings.push('Martingale recovery with a high multiplier or many steps is usually High risk.');
    }
    if (!/^[0-9A-Za-z][0-9A-Za-z._-]{0,19}$/.test(design.version.trim())) errors.push('Use a version such as 1.0.0.');
    if (!design.license.trim()) errors.push('Choose or enter a licence.');
    if (design.price_type === 'paid') {
        const price = Number(design.price);
        if (!Number.isFinite(price) || price <= 0) errors.push('Enter a price greater than 0 for a paid bot.');
        warnings.push('Payments are not enabled yet. A paid bot cannot be downloaded by other users.');
    }
    if (!['Low', 'Medium', 'High'].includes(design.risk)) errors.push('Choose a risk classification: Low, Medium or High.');

    const text = `${design.plain_english} ${design.description}`;
    UNSUPPORTED_CONDITION_PATTERNS.forEach(item => {
        if (item.pattern.test(text)) errors.push(item.message);
    });
    if (/<!DOCTYPE|<!ENTITY|<script/i.test(text)) errors.push('The description contains content that is not allowed.');

    return { ok: errors.length === 0, errors: Array.from(new Set(errors)), warnings: Array.from(new Set(warnings)) };
};

export const buildStrategyManifest = (design: TStrategyDesign): TStrategyManifest => ({
    schema: 'davies-strategy/1',
    name: design.name,
    market: design.market,
    entry: {
        rule: design.initial,
        timing: 'next_tick',
        duration_ticks: design.duration_ticks,
    },
    recovery: {
        rule: design.recovery,
        after_consecutive_losses: design.recovery_after_losses,
        max_steps: design.max_recovery_steps,
        martingale_multiplier: design.martingale_multiplier,
    },
    risk: {
        stake: design.stake,
        take_profit: design.take_profit,
        stop_loss: design.stop_loss,
        max_consecutive_losses: design.max_consecutive_losses,
        max_stake: design.max_stake,
        max_total_exposure: design.max_total_exposure,
        session_minutes: design.session_minutes,
        execution_speed: design.execution_speed,
    },
    contract_types: design.contract_types,
    version: design.version,
});

export const strategySummary = (design: TStrategyDesign): string[] => {
    const lines = [
        `Bot: ${design.name}`,
        `Market: ${design.market.name} (${design.market.symbol})`,
        `Initial trade: ${design.initial.side.toUpperCase()} ${design.initial.barrier} (${design.initial.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER'}, ${design.duration_ticks} tick${design.duration_ticks === 1 ? '' : 's'})`,
        `Entry: next live tick (no extra digit trigger)`,
        design.recovery
            ? `Recovery: ${design.recovery.side.toUpperCase()} ${design.recovery.barrier} after ${design.recovery_after_losses} consecutive loss${design.recovery_after_losses === 1 ? '' : 'es'}, up to ${design.max_recovery_steps} step(s), stake x${design.martingale_multiplier}`
            : 'Recovery: none configured',
        `Stake: ${design.stake} · TP: ${design.take_profit || 'off'} · SL: ${design.stop_loss || 'off'}`,
        `Limits: max stake ${design.max_stake}, max total exposure ${design.max_total_exposure}, max consecutive losses ${design.max_consecutive_losses}, session ${design.session_minutes} min`,
        `Execution speed: ${design.execution_speed.toUpperCase()}`,
        `Risk classification: ${design.risk}`,
        `Category: ${design.category} · Contract types: ${design.contract_types.join(', ')}`,
        `Markets: ${design.markets.join(', ')}`,
        `Version: ${design.version} · Licence: ${design.license} · Redistribution: ${design.redistribution} · ${design.price_type === 'paid' ? `Paid ${design.price}` : 'Free'}`,
    ];
    return lines;
};

/**
 * Build an executable DBot XML for the strategy. The initial trade, stake,
 * duration and market are real trade definition blocks. The full structured
 * manifest (including the recovery rule) is stored in an XML comment so the
 * file stays valid for Bot Builder and readable by the Davies engine.
 */
export const buildStrategyXml = (design: TStrategyDesign, currency = 'USD'): string => {
    const xml = buildDigitBotXml({
        symbol: design.market.symbol,
        market: design.market.market,
        submarket: design.market.submarket,
        contract_type: design.initial.side === 'over' ? 'DIGITOVER' : 'DIGITUNDER',
        prediction: design.initial.barrier,
        stake: design.stake,
        duration: design.duration_ticks,
        duration_unit: 't',
        currency,
    });
    const manifest = JSON.stringify(buildStrategyManifest(design)).replace(/--/g, '- -');
    const comment = `<!-- davies-strategy:${manifest} -->`;
    return xml.replace(/(<xml\b[^>]*>)/, `$1\n  ${comment}`);
};

export const readStrategyManifestFromXml = (xml: string): TStrategyManifest | null => {
    const match = /<!--\s*davies-strategy:([\s\S]*?)\s*-->/.exec(xml);
    if (!match) return null;
    try {
        const parsed = JSON.parse(match[1].replace(/- -/g, '--')) as TStrategyManifest;
        return parsed?.schema === 'davies-strategy/1' ? parsed : null;
    } catch {
        return null;
    }
};
