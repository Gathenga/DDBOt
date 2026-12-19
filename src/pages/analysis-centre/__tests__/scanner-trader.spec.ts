import { validateScannerConfig, type TScannerTraderConfig } from '../scanner-trader';

const baseConfig = (overrides: Partial<TScannerTraderConfig> = {}): TScannerTraderConfig => ({
    symbol: 'R_75',
    market_name: 'Volatility 75 Index',
    market: 'synthetic_index',
    submarket: 'random_index',
    initial: { side: 'over', barrier: 2 },
    recovery: { side: 'under', barrier: 7 },
    recovery_after_losses: 1,
    stake: 1,
    take_profit: 5,
    stop_loss: 5,
    martingale_multiplier: 2,
    max_recovery_steps: 3,
    max_consecutive_losses: 3,
    duration_ticks: 1,
    execution_speed: 'balanced',
    max_stake: 20,
    max_total_exposure: 100,
    session_minutes: 60,
    max_trades: 20,
    ...overrides,
});

describe('scanner trader risk validation', () => {
    it('accepts a safe demo configuration with OVER 2 and UNDER 7 recovery', () => {
        const result = validateScannerConfig(baseConfig(), 1000, 'USD');
        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.value.initial).toEqual({ side: 'over', barrier: 2 });
            expect(result.value.recovery).toEqual({ side: 'under', barrier: 7 });
            expect(result.value.max_potential_stake).toBe(8);
        }
    });

    it('rejects impossible barriers', () => {
        const over_nine = validateScannerConfig(baseConfig({ initial: { side: 'over', barrier: 9 } }), 1000);
        expect(over_nine.ok).toBe(false);
        if (!over_nine.ok) expect(over_nine.errors.join(' ')).toContain('OVER barrier must be a digit from 0 to 8');

        const under_zero = validateScannerConfig(baseConfig({ recovery: { side: 'under', barrier: 0 } }), 1000);
        expect(under_zero.ok).toBe(false);
        if (!under_zero.ok) expect(under_zero.errors.join(' ')).toContain('UNDER barrier must be a digit from 1 to 9');
    });

    it('never allows a recovery stake above the maximum stake or balance', () => {
        const over_max = validateScannerConfig(baseConfig({ max_stake: 5 }), 1000, 'KES');
        expect(over_max.ok).toBe(false);
        if (!over_max.ok) expect(over_max.errors.join(' ')).toContain('above the maximum stake');
        if (!over_max.ok) expect(over_max.errors.join(' ')).toContain('KES');

        const over_balance = validateScannerConfig(baseConfig({ max_stake: 500, max_total_exposure: 1000 }), 4, 'GBP');
        expect(over_balance.ok).toBe(false);
        if (!over_balance.ok) expect(over_balance.errors.join(' ')).toContain('available balance');
    });

    it('requires a take-profit or stop-loss target and limits the session', () => {
        const no_limits = validateScannerConfig(baseConfig({ take_profit: 0, stop_loss: 0 }), 1000);
        expect(no_limits.ok).toBe(false);
        if (!no_limits.ok) expect(no_limits.errors.join(' ')).toContain('take profit or a stop loss');

        const bad_multiplier = validateScannerConfig(baseConfig({ martingale_multiplier: 3.5 }), 10000);
        expect(bad_multiplier.ok).toBe(false);
        if (!bad_multiplier.ok) expect(bad_multiplier.errors.join(' ')).toContain('cannot be more than 3');

        const zero_stake = validateScannerConfig(baseConfig({ stake: 0 }), 1000);
        expect(zero_stake.ok).toBe(false);
    });
});
