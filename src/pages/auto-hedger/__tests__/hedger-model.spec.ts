import {
    buildContractCatalog,
    computeNextStakes,
    computePairMath,
    defaultBarrierFor,
    DEFAULT_SETTINGS,
    effectiveDurations,
    effectiveStakes,
    initialRecoveryState,
    loadSettings,
    maxCycles,
    migrateSettings,
    optionDurationFit,
    resolveOptionId,
    unavailableReferenceContracts,
    validatePairCompatibility,
    validateSettings,
} from '../hedger-model';

const offers = [
    { contract_type: 'CALL', barrier_category: 'euro_atm', contract_category: 'callput' },
    { contract_type: 'PUT', barrier_category: 'euro_atm', contract_category: 'callput' },
    { contract_type: 'CALL', barrier_category: 'euro_non_atm', contract_category: 'callput' },
    { contract_type: 'PUT', barrier_category: 'euro_non_atm', contract_category: 'callput' },
    { contract_type: 'HIGHER', contract_category: 'higherlower', contract_display: 'Higher' },
    { contract_type: 'LOWER', contract_category: 'higherlower', contract_display: 'Lower' },
    { contract_type: 'DIGITEVEN', contract_category: 'digits' },
    { contract_type: 'DIGITODD', contract_category: 'digits' },
    { contract_type: 'DIGITOVER', contract_category: 'digits' },
    { contract_type: 'DIGITUNDER', contract_category: 'digits' },
    { contract_type: 'DIGITMATCH', contract_category: 'digits' },
    { contract_type: 'DIGITDIFF', contract_category: 'digits' },
    { contract_type: 'ONETOUCH', contract_category: 'touchnotouch' },
    { contract_type: 'NOTOUCH', contract_category: 'touchnotouch' },
    { contract_type: 'EXPIRYMISS', contract_category: 'endsinout' },
    { contract_type: 'EXPIRYRANGE', contract_category: 'endsinout' },
    { contract_type: 'TICKHIGH', contract_category: 'highlowticks' },
    { contract_type: 'TICKLOW', contract_category: 'highlowticks' },
];

const catalog = buildContractCatalog(offers);

const settings = { ...DEFAULT_SETTINGS, symbol: 'R_100', duration: '5', cycles: '5' };
const ctx = { is_connected: true, is_logged_in: true, balance: 1000, is_virtual: true, catalog };

describe('Auto Hedger contract discovery', () => {
    it('builds selectable contracts from real offers and keeps Higher/Lower separate', () => {
        const ids = catalog.map(option => option.id);
        expect(ids).toContain('CALL');
        expect(ids).toContain('HIGHER');
        expect(ids).toContain('LOWER');
        expect(ids).not.toContain('CALL|euro_non_atm');
        expect(ids).toContain('DIGITOVER');
        expect(ids).toContain('EXPIRYMISS');
        expect(ids).toContain('TICKHIGH');
        const higher = catalog.find(option => option.id === 'HIGHER')!;
        expect(higher.contract_type).toBe('HIGHER');
        expect(higher.label).toBe('Higher');
        expect(higher.param_kind).toBe('barrier');
        expect(higher.category).toBe('Higher / Lower');
        const rise = catalog.find(option => option.id === 'CALL')!;
        expect(rise.label).toBe('Rise');
        expect(rise.param_kind).toBe('none');
    });

    it('maps older CALL/PUT non-ATM offers and saved settings to HIGHER/LOWER', () => {
        const legacy = buildContractCatalog([
            { contract_type: 'CALL', barrier_category: 'euro_non_atm', contract_category: 'callput' },
            { contract_type: 'PUT', barrier_category: 'euro_non_atm', contract_category: 'callput' },
        ]);
        expect(legacy.map(option => option.id)).toEqual(['HIGHER', 'LOWER']);
        expect(legacy[0].contract_type).toBe('HIGHER');
        expect(legacy[0].param_kind).toBe('barrier');
        expect(resolveOptionId('CALL|euro_non_atm', legacy)).toBe('HIGHER');
        expect(resolveOptionId('PUT|euro_non_atm', legacy)).toBe('LOWER');
        const migrated = migrateSettings({ pair_id: 'higher_lower', symbol: '1HZ100V' });
        expect(migrated.contract_a).toBe('HIGHER');
        expect(migrated.contract_b).toBe('LOWER');
        expect(defaultBarrierFor(legacy[0])).toBe('+0.10');
        expect(defaultBarrierFor(legacy[1])).toBe('-0.10');
    });

    it('marks digit parameters and second barriers correctly', () => {
        const over = catalog.find(option => option.id === 'DIGITOVER')!;
        expect(over.param_kind).toBe('digit');
        const one_touch = catalog.find(option => option.id === 'ONETOUCH')!;
        expect(one_touch.param_kind).toBe('barrier');
        const ends_out = catalog.find(option => option.id === 'EXPIRYMISS')!;
        expect(ends_out.label).toBe('Ends Out');
        expect(ends_out.param_kind).toBe('barrier');
        const ticks = catalog.find(option => option.id === 'TICKHIGH')!;
        expect(ticks.label).toBe('High Tick');
        expect(ticks.param_kind).toBe('tick');
    });

    it('enforces the duration ranges from the live contract list', () => {
        const bounded = buildContractCatalog([
            { contract_type: 'HIGHER', contract_category: 'higherlower', min_duration: '5t', max_duration: '10t' },
            { contract_type: 'LOWER', contract_category: 'higherlower', min_duration: '5t', max_duration: '10t' },
            { contract_type: 'HIGHER', contract_category: 'higherlower', min_duration: '15s', max_duration: '1d' },
            { contract_type: 'LOWER', contract_category: 'higherlower', min_duration: '15s', max_duration: '1d' },
        ]);
        const base = {
            ...DEFAULT_SETTINGS,
            symbol: '1HZ100V',
            contract_a: 'HIGHER',
            contract_b: 'LOWER',
            barrier_a: '+0.10',
            barrier_b: '-0.10',
            duration: '2',
            duration_unit: 't' as const,
        };
        expect(validatePairCompatibility(base, bounded).errors.join(' ')).toMatch(
            /Contract A \(Higher\) duration must be from 5 to 10 ticks/
        );
        expect(validatePairCompatibility({ ...base, duration: '5' }, bounded).errors).toEqual([]);
        expect(optionDurationFit(base, bounded)).toEqual({ duration: '5', duration_b: '5' });
        expect(
            validatePairCompatibility({ ...base, duration: '5', duration_unit: 's' }, bounded).errors.join(' ')
        ).toMatch(/15 seconds to 86400 seconds/);
        expect(
            validatePairCompatibility({ ...base, duration: '20', duration_unit: 't' }, bounded).errors.join(' ')
        ).toMatch(/5 to 10 ticks/);
        expect(validatePairCompatibility({ ...base, duration: '1', duration_unit: 'm' }, bounded).errors).toEqual([]);
    });

    it('lists reference contracts missing from the real offer list as unavailable', () => {
        const digits_only = buildContractCatalog(offers.filter(offer => offer.contract_type.startsWith('DIGIT')));
        const unavailable = unavailableReferenceContracts(digits_only).map(item => item.contract_type);
        expect(unavailable).toContain('CALL');
        expect(unavailable).not.toContain('DIGITEVEN');
        expect(unavailableReferenceContracts([])).toEqual([]);
    });
});

describe('Auto Hedger independent pair selection', () => {
    it('accepts independent combinations such as Even + Even, Odd + Odd and Even + Odd', () => {
        const even_even = validatePairCompatibility({ ...settings, contract_a: 'DIGITEVEN', contract_b: 'DIGITEVEN' }, catalog);
        expect(even_even.errors).toEqual([]);
        expect(even_even.relation).toBe('same');
        expect(even_even.warnings.length).toBeGreaterThan(0);

        const odd_odd = validatePairCompatibility({ ...settings, contract_a: 'DIGITODD', contract_b: 'DIGITODD' }, catalog);
        expect(odd_odd.errors).toEqual([]);
        expect(odd_odd.relation).toBe('same');

        const even_odd = validatePairCompatibility({ ...settings, contract_a: 'DIGITEVEN', contract_b: 'DIGITODD' }, catalog);
        expect(even_odd.errors).toEqual([]);
        expect(even_odd.relation).toBe('opposing');
        expect(even_odd.outcomes.find(item => item.key === 'both_win')!.possible).toBe(false);
        expect(even_odd.outcomes.find(item => item.key === 'both_lose')!.possible).toBe(false);
    });

    it('supports Rise + Fall and blocks unavailable contracts', () => {
        expect(validatePairCompatibility(settings, catalog).errors).toEqual([]);
        const missing = validatePairCompatibility({ ...settings, contract_a: 'MULTUP', contract_b: 'PUT' }, catalog);
        expect(missing.errors.join(' ')).toMatch(/Contract A .* is not offered/);
        expect(validateSettings({ ...settings, contract_a: 'CALL', contract_b: 'MULTUP' }, ctx).join(' ')).toMatch(/not offered/);
    });

    it('requires a barrier for Higher/Lower and Touch/No Touch and digits for digit contracts', () => {
        const higher_lower = {
            ...settings,
            contract_a: 'HIGHER',
            contract_b: 'LOWER',
        };
        expect(validatePairCompatibility(higher_lower, catalog).errors.join(' ')).toMatch(/barrier for Contract A/);
        const with_barriers = { ...higher_lower, barrier_a: '+0.10', barrier_b: '-0.10' };
        expect(validatePairCompatibility(with_barriers, catalog).errors).toEqual([]);
        const same_barrier = validatePairCompatibility(
            { ...higher_lower, barrier_a: '+0.10', barrier_b: '+0.10' },
            catalog
        );
        expect(same_barrier.errors).toEqual([]);
        expect(same_barrier.relation).toBe('opposing');
        expect(same_barrier.outcomes.find(item => item.key === 'both_win')!.possible).toBe(false);
        expect(same_barrier.outcomes.find(item => item.key === 'both_lose')!.possible).toBe(true);
        const old_ids = validatePairCompatibility(
            { ...settings, contract_a: 'CALL|euro_non_atm', contract_b: 'PUT|euro_non_atm', barrier_a: '+0.10', barrier_b: '-0.10' },
            catalog
        );
        expect(old_ids.errors).toEqual([]);
        const bad_tick = validatePairCompatibility(
            { ...settings, contract_a: 'TICKHIGH', contract_b: 'TICKLOW', prediction_a: '0', prediction_b: '11' },
            catalog
        );
        expect(bad_tick.errors.join(' ')).toMatch(/selected tick must be from 1 to 10/);

        const match = { ...settings, contract_a: 'DIGITMATCH', contract_b: 'DIGITDIFF', prediction_a: '7', prediction_b: '7' };
        const compat = validatePairCompatibility(match, catalog);
        expect(compat.errors).toEqual([]);
        expect(compat.relation).toBe('opposing');
        expect(compat.note).toMatch(/same digit/);

        const bad_digit = { ...match, prediction_a: '12' };
        expect(validatePairCompatibility(bad_digit, catalog).errors.join(' ')).toMatch(/prediction digit/);
    });

    it('explains different settlement conditions for Digit Over + Digit Under', () => {
        const compat = validatePairCompatibility(
            { ...settings, contract_a: 'DIGITOVER', contract_b: 'DIGITUNDER', prediction_a: '5', prediction_b: '5' },
            catalog
        );
        expect(compat.errors).toEqual([]);
        expect(compat.relation).toBe('mixed');
        expect(compat.note).toMatch(/both can lose/i);
        expect(compat.outcomes.find(item => item.key === 'both_lose')!.possible).toBe(true);
        expect(compat.outcomes.find(item => item.key === 'both_win')!.possible).toBe(true);
    });

    it('allows independent durations only when both contracts end at the same time', () => {
        const mismatch = {
            ...settings,
            same_duration: false,
            duration: '5',
            duration_unit: 't' as const,
            duration_b: '7',
            duration_unit_b: 't' as const,
        };
        expect(validatePairCompatibility(mismatch, catalog).errors.join(' ')).toMatch(/end at different times/);
        expect(validatePairCompatibility(mismatch, catalog).timing.compatible).toBe(false);

        const same_seconds = {
            ...settings,
            same_duration: false,
            duration: '1',
            duration_unit: 'm' as const,
            duration_b: '60',
            duration_unit_b: 's' as const,
        };
        const compat = validatePairCompatibility(same_seconds, catalog);
        expect(compat.errors).toEqual([]);
        expect(compat.timing.compatible).toBe(true);
        expect(effectiveDurations(same_seconds)).toEqual({ duration_a: 1, unit_a: 'm', duration_b: 60, unit_b: 's' });
    });

    it('validates a good configuration and reports real problems', () => {
        expect(validateSettings(settings, ctx)).toEqual([]);
        const bad = validateSettings(
            {
                ...settings,
                symbol: '',
                stake_a: '0',
                duration: '50',
                contract_a: 'HIGHER',
                barrier_a: '',
                stop_loss: '0',
                max_exposure: '0',
            },
            ctx
        );
        const text = bad.join(' ');
        expect(text).toMatch(/Select a market/);
        expect(text).toMatch(/Contract A stake/);
        expect(text).toMatch(/tick duration/);
        expect(text).toMatch(/barrier for Contract A/);
        expect(text).toMatch(/Stop loss/);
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
        expect(
            validateSettings({ ...settings, stake_a: '15', stake_b: '15', equal_stake: false, max_exposure: '20' }, ctx).join(' ')
        ).toMatch(/maximum total exposure/);
        expect(
            validateSettings({ ...settings, stake_a: '600', stake_b: '500', equal_stake: false, max_exposure: '5000' }, { ...ctx, balance: 1000 }).join(' ')
        ).toMatch(/account balance/);
    });

    it('validates execution mode cycle limits', () => {
        const limited = validateSettings({ ...settings, execution_mode: 'limited', cycles: '0' }, ctx);
        expect(limited.join(' ')).toMatch(/Maximum number of cycles/);
        expect(validateSettings({ ...settings, execution_mode: 'once', cycles: '0' }, ctx)).toEqual([]);
        expect(validateSettings({ ...settings, execution_mode: 'continuous', cycles: '0' }, ctx)).toEqual([]);
    });
});

describe('Auto Hedger math and recovery', () => {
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
        const martingale = {
            ...settings,
            recovery_mode: 'martingale' as const,
            stake_a: '1',
            stake_b: '1',
            martingale_multiplier: '2',
            max_martingale_steps: '2',
        };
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

    it('can keep recovery steps after a win when reset after win is off', () => {
        const martingale = {
            ...settings,
            recovery_mode: 'martingale' as const,
            stake_a: '1',
            stake_b: '1',
            martingale_multiplier: '2',
            max_martingale_steps: '3',
            reset_after_win: false,
        };
        const after_loss = computeNextStakes(martingale, { pnl: -2, session_pnl: -2, a_won: false, b_won: false }, initialRecoveryState());
        expect(after_loss.stake_a).toBe(2);
        const after_win = computeNextStakes(martingale, { pnl: 1, session_pnl: -1, a_won: true, b_won: false }, after_loss);
        expect(after_win.stake_a).toBe(2);
        expect(after_win.steps).toBe(1);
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

    it('computes the cycle total for each execution mode', () => {
        expect(maxCycles({ ...settings, execution_mode: 'once', cycles: '9' })).toBe(1);
        expect(maxCycles({ ...settings, execution_mode: 'continuous', cycles: '9' })).toBe(0);
        expect(maxCycles({ ...settings, execution_mode: 'limited', cycles: '9' })).toBe(9);
    });
});

describe('Auto Hedger settings migration', () => {
    it('keeps v1 settings and maps the old pair id to two contract types', () => {
        window.localStorage.clear();
        window.localStorage.setItem(
            'davies-auto-hedger-settings-v1',
            JSON.stringify({
                symbol: 'R_100',
                pair_id: 'match_differ',
                stake_a: '2',
                stake_b: '3',
                equal_stake: false,
                prediction: '7',
                cycles: '4',
                duration: '5',
                duration_unit: 't',
                sound: false,
            })
        );
        const loaded = loadSettings();
        expect(loaded.symbol).toBe('R_100');
        expect(loaded.contract_a).toBe('DIGITMATCH');
        expect(loaded.contract_b).toBe('DIGITDIFF');
        expect(loaded.prediction_a).toBe('7');
        expect(loaded.prediction_b).toBe('7');
        expect(loaded.stake_a).toBe('2');
        expect(loaded.stake_b).toBe('3');
        expect(loaded.equal_stake).toBe(false);
        expect(loaded.cycles).toBe('4');
        expect(loaded.duration).toBe('5');
        expect(loaded.sound).toBe(false);
        expect(loaded.execution_mode).toBe('limited');
    });

    it('does not overwrite new-style settings', () => {
        const migrated = migrateSettings({
            contract_a: 'DIGITEVEN',
            contract_b: 'DIGITEVEN',
            execution_mode: 'continuous',
            reset_after_win: false,
        });
        expect(migrated.contract_a).toBe('DIGITEVEN');
        expect(migrated.contract_b).toBe('DIGITEVEN');
        expect(migrated.execution_mode).toBe('continuous');
        expect(migrated.reset_after_win).toBe(false);
    });
});
