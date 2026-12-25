import {
    availablePairs,
    computeNextStakes,
    computePairMath,
    DEFAULT_SETTINGS,
    effectiveStakes,
    initialRecoveryState,
    isPairAvailable,
    PAIRS,
    validateSettings,
} from '../hedger-model';

const offers = [
    { contract_type: 'CALL', barrier_category: 'euro_atm' },
    { contract_type: 'PUT', barrier_category: 'euro_atm' },
    { contract_type: 'DIGITEVEN' },
    { contract_type: 'DIGITODD' },
    { contract_type: 'DIGITMATCH' },
    { contract_type: 'DIGITDIFF' },
    { contract_type: 'ONETOUCH' },
    { contract_type: 'NOTOUCH' },
];

const settings = { ...DEFAULT_SETTINGS, symbol: 'R_100', duration: '5', cycles: '5' };

const ctx = { is_connected: true, is_logged_in: true, balance: 1000, is_virtual: true, offers };

describe('Auto Hedger model', () => {
    it('lists only contract pairs that the market offers', () => {
        expect(availablePairs(offers).map(pair => pair.id)).toEqual([
            'rise_fall',
            'even_odd',
            'match_differ',
            'touch_notouch',
        ]);
        const only_digits = offers.filter(offer => offer.contract_type.startsWith('DIGIT'));
        expect(availablePairs(only_digits).map(pair => pair.id)).toEqual(['even_odd', 'match_differ']);
        expect(isPairAvailable(PAIRS[0], [])).toBe(false);
    });

    it('keeps higher/lower available only when non-atm quotes exist', () => {
        const higher_lower = PAIRS.find(pair => pair.id === 'higher_lower')!;
        expect(isPairAvailable(higher_lower, offers)).toBe(false);
        expect(
            isPairAvailable(higher_lower, [
                { contract_type: 'CALL', barrier_category: 'euro_non_atm' },
                { contract_type: 'PUT', barrier_category: 'euro_non_atm' },
            ])
        ).toBe(true);
    });

    it('validates a good configuration and reports real problems', () => {
        expect(validateSettings(settings, ctx)).toEqual([]);
        const bad = validateSettings(
            { ...settings, symbol: '', stake_a: '0', duration: '50', barrier_a: '' , pair_id: 'touch_notouch', stop_loss: '0' },
            ctx
        );
        expect(bad.join(' ')).toMatch(/Select a market/);
        expect(bad.join(' ')).toMatch(/Contract A stake/);
        expect(bad.join(' ')).toMatch(/tick duration/);
        expect(bad.join(' ')).toMatch(/barrier for Contract A/);
        expect(bad.join(' ')).toMatch(/Stop loss/);
    });

    it('uses equal stake mode and independent stakes correctly', () => {
        expect(effectiveStakes({ ...settings, stake_a: '2', stake_b: '9', equal_stake: true })).toEqual({
            stake_a: 2,
            stake_b: 2,
        });
        expect(effectiveStakes({ ...settings, stake_a: '2', stake_b: '9', equal_stake: false })).toEqual({
            stake_a: 2,
            stake_b: 9,
        });
    });

    it('blocks demo or real mode when the active account type does not match', () => {
        expect(validateSettings({ ...settings, trading_mode: 'real' }, ctx).join(' ')).toMatch(/active account is a demo/);
        expect(
            validateSettings({ ...settings, trading_mode: 'demo' }, { ...ctx, is_virtual: false }).join(' ')
        ).toMatch(/active account is a real/);
    });

    it('blocks a pair stake above the maximum exposure or balance', () => {
        expect(validateSettings({ ...settings, stake_a: '15', stake_b: '15', equal_stake: false, max_exposure: '20' }, ctx).join(' ')).toMatch(
            /maximum total exposure/
        );
        expect(validateSettings({ ...settings, stake_a: '600', stake_b: '500', equal_stake: false, max_exposure: '5000' }, { ...ctx, balance: 1000 }).join(' ')).toMatch(
            /account balance/
        );
    });

    it('calculates the combined result for every outcome from real payouts', () => {
        const math = computePairMath(1, 1, 1.92, 1.92);
        expect(math.total_cost).toBe(2);
        expect(math.combined_payout).toBe(3.84);
        expect(math.a_wins).toBe(-0.08);
        expect(math.b_wins).toBe(-0.08);
        expect(math.both_win).toBe(1.84);
        expect(math.both_lose).toBe(-2);
        expect(math.worst_outcome).toBe(-2);
    });

    it('shows that a winning side may not cover the losing stake', () => {
        const math = computePairMath(1, 5, 1.92, 9.0);
        expect(math.a_wins).toBe(-4.08);
        expect(math.b_wins).toBe(3);
        expect(math.both_lose).toBe(-6);
    });

    it('fixed recovery keeps the base stakes', () => {
        const next = computeNextStakes(settings, { pnl: -2, session_pnl: -2, a_won: false, b_won: false }, initialRecoveryState());
        expect(next.stake_a).toBe(1);
        expect(next.stake_b).toBe(1);
        expect(next.steps).toBe(0);
    });

    it('martingale grows after a loss, caps at max steps and resets after a win', () => {
        const martingale = { ...settings, recovery_mode: 'martingale' as const, stake_a: '1', stake_b: '1', martingale_multiplier: '2', max_martingale_steps: '2' };
        let state = initialRecoveryState();
        let result = computeNextStakes(martingale, { pnl: -2, session_pnl: -2, a_won: false, b_won: false }, state);
        expect(result.stake_a).toBe(2);
        expect(result.steps).toBe(1);
        state = result;
        result = computeNextStakes(martingale, { pnl: -4, session_pnl: -6, a_won: false, b_won: false }, state);
        expect(result.stake_a).toBe(4);
        expect(result.steps).toBe(2);
        state = result;
        result = computeNextStakes(martingale, { pnl: -8, session_pnl: -14, a_won: false, b_won: false }, state);
        expect(result.stake_a).toBe(4);
        expect(result.steps).toBe(2);
        result = computeNextStakes(martingale, { pnl: 1, session_pnl: -13, a_won: true, b_won: false }, result);
        expect(result.stake_a).toBe(1);
        expect(result.steps).toBe(0);
    });

    it('combined recovery scales stakes from the real session loss and resets when recovered', () => {
        const combined = { ...settings, recovery_mode: 'combined' as const, stake_a: '1', stake_b: '1', max_martingale_steps: '3' };
        const next = computeNextStakes(combined, { pnl: -2, session_pnl: -2, a_won: false, b_won: false }, initialRecoveryState());
        expect(next.stake_a).toBe(2);
        expect(next.stake_b).toBe(2);
        const recovered = computeNextStakes(combined, { pnl: 3, session_pnl: 1, a_won: true, b_won: false }, { ...next });
        expect(recovered.stake_a).toBe(1);
        expect(recovered.stake_b).toBe(1);
    });

    it('independent recovery grows each side only after that side loses', () => {
        const independent = {
            ...settings,
            recovery_mode: 'independent' as const,
            equal_stake: false,
            stake_a: '1',
            stake_b: '2',
            martingale_multiplier_a: '2',
            martingale_multiplier_b: '3',
            max_steps_a: '2',
            max_steps_b: '1',
        };
        const next = computeNextStakes(independent, { pnl: 1, session_pnl: 1, a_won: true, b_won: false }, initialRecoveryState());
        expect(next.stake_a).toBe(1);
        expect(next.stake_b).toBe(6);
        expect(next.streak_a).toBe(0);
        expect(next.streak_b).toBe(1);
        const capped = computeNextStakes(independent, { pnl: -8, session_pnl: -7, a_won: false, b_won: false }, next);
        expect(capped.stake_a).toBe(2);
        expect(capped.stake_b).toBe(6);
        expect(capped.streak_a).toBe(1);
        expect(capped.streak_b).toBe(1);
    });
});
