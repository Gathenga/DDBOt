import {
    buildStrategyManifest,
    buildStrategyXml,
    parseStrategyText,
    readStrategyManifestFromXml,
    strategySummary,
    validateStrategy,
} from '../strategy-designer';

const EXAMPLE = `Bot name: SUPER OVER/UNDER BOT
Initial trade: OVER 2.
If the trade wins, continue with the configured strategy.
If the trade loses, recover using UNDER 7.
Market: Volatility 75 Index.
Stake: 1, duration 1 tick, take profit 5, stop loss 5, multiplier 2, max recovery steps 3, max consecutive losses 3.`;

describe('strategy designer', () => {
    it('parses the plain-English example into structured initial and recovery rules', () => {
        const design = parseStrategyText(EXAMPLE);
        expect(design.market.symbol).toBe('R_75');
        expect(design.initial).toEqual({ side: 'over', barrier: 2 });
        expect(design.recovery).toEqual({ side: 'under', barrier: 7 });
        expect(design.duration_ticks).toBe(1);
        expect(design.stake).toBe(1);
        expect(design.martingale_multiplier).toBe(2);
        expect(design.max_recovery_steps).toBe(3);
        expect(design.max_consecutive_losses).toBe(3);
        expect(design.take_profit).toBe(5);
        expect(design.stop_loss).toBe(5);
        expect(design.contract_types).toEqual(['DIGITOVER']);
        expect(validateStrategy(design).ok).toBe(true);
    });

    it('builds an executable XML bot and a readable manifest', () => {
        const design = parseStrategyText(EXAMPLE);
        const xml = buildStrategyXml(design, 'KES');
        expect(xml).toContain('<field name="TYPE_LIST">DIGITOVER</field>');
        expect(xml).toContain('<field name="SYMBOL_LIST">R_75</field>');
        expect(xml).toContain('<field name="MARKET_LIST">synthetic_index</field>');
        // Currency is supplied by the active Deriv account at execution time; the manifest records the rule.
        expect(xml).toMatch(/<field name="NUM">2<\/field>/);
        const manifest = readStrategyManifestFromXml(xml);
        expect(manifest?.entry.rule).toEqual({ side: 'over', barrier: 2 });
        expect(manifest?.recovery.rule).toEqual({ side: 'under', barrier: 7 });
        expect(manifest?.risk.take_profit).toBe(5);
        expect(buildStrategyManifest(design).schema).toBe('davies-strategy/1');
        expect(strategySummary(design).join('\n')).toContain('Recovery: UNDER 7');
    });

    it('rejects impossible barriers and missing recovery instructions', () => {
        const over_nine = parseStrategyText('Initial trade: OVER 9. If the trade loses, recover using UNDER 7.');
        expect(validateStrategy(over_nine).errors.join(' ')).toContain('OVER barrier must be a digit from 0 to 8');

        const under_zero = parseStrategyText('Initial trade: UNDER 0. If the trade loses, recover using UNDER 7.');
        expect(validateStrategy(under_zero).errors.join(' ')).toContain('UNDER barrier must be a digit from 1 to 9');

        const missing_recovery = parseStrategyText('Initial trade: OVER 2. If the trade loses, recover using the best option.');
        expect(validateStrategy(missing_recovery).errors.join(' ')).toContain('no stable OVER or UNDER rule was found');
    });

    it('rejects unsupported execution conditions with a clear explanation', () => {
        const design = parseStrategyText('Initial trade: OVER 2. Buy only when RSI is below 30 on volatility 75.');
        const result = validateStrategy(design);
        expect(result.ok).toBe(false);
        expect(result.errors.join(' ')).toContain('Indicator conditions');

        const digit_trigger = parseStrategyText('Initial trade: OVER 2. Enter when the last digit is 4.');
        expect(validateStrategy(digit_trigger).errors.join(' ')).toContain('trigger is not supported');
    });

    it('checks recovery stake against the maximum stake and required fields', () => {
        const design = parseStrategyText(EXAMPLE);
        const result = validateStrategy({ ...design, max_stake: 5, martingale_multiplier: 3, max_recovery_steps: 3, stake: 1 });
        expect(result.ok).toBe(false);
        expect(result.errors.join(' ')).toContain('above the maximum stake');

        const no_name = validateStrategy({ ...design, name: 'ab' });
        expect(no_name.errors.join(' ')).toContain('at least 3 characters');
    });
});
