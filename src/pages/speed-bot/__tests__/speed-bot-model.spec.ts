import {
    assistantNotes,
    buildSpeedCatalog,
    DEFAULT_SPEED_SETTINGS,
    fitSpeedDuration,
    limitBreach,
    migrateSpeedSettings,
    nextTradeLegs,
    recoveryAfterResult,
    recoveryProgression,
    speedDefaultsForOption,
    tickDecision,
    usesSecondContract,
    validateSpeedSettings,
    type TAssistantInput,
    type TSpeedSettings,
} from '../speed-bot-model';

const offers = [
    { contract_type: 'DIGITOVER', contract_category: 'digits', contract_display: 'Digit Over', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITUNDER', contract_category: 'digits', contract_display: 'Digit Under', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITEVEN', contract_category: 'digits', contract_display: 'Even', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITODD', contract_category: 'digits', contract_display: 'Odd', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'CALL', contract_category: 'callput', contract_display: 'Rise', barrier_category: 'euro_atm', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'PUT', contract_category: 'callput', contract_display: 'Fall', barrier_category: 'euro_atm', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'CALL', contract_category: 'callput', barrier_category: 'euro_non_atm', min_duration: '5t', max_duration: '10t' },
    { contract_type: 'PUT', contract_category: 'callput', barrier_category: 'euro_non_atm', min_duration: '5t', max_duration: '10t' },
    { contract_type: 'RANGE', contract_category: 'staysinout', contract_display: 'Stays In', barrier_category: 'euro_non_atm', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'ONETOUCH', contract_category: 'touchnotouch', contract_display: 'Touch', barrier_category: 'euro_non_atm', min_duration: '1d', max_duration: '365d' },
    { contract_type: 'DIGITMATCH', contract_category: 'digits', contract_display: 'Matches', min_duration: '1t', max_duration: '10t' },
];

const catalog = buildSpeedCatalog(offers);

const settings = (patch: Partial<TSpeedSettings> = {}): TSpeedSettings => ({
    ...DEFAULT_SPEED_SETTINGS,
    symbol: '1HZ100V',
    ...patch,
});

const validCtx = {
    is_connected: true,
    is_logged_in: true,
    balance: 10000,
    is_virtual: true,
    catalog,
};

describe('Speed Bot contract catalog', () => {
    it('maps legacy CALL/PUT barrier offers to HIGHER/LOWER and groups all offered types', () => {
        const ids = catalog.map(option => option.id);
        expect(ids).toContain('HIGHER');
        expect(ids).toContain('LOWER');
        expect(ids).toContain('DIGITOVER');
        expect(ids).toContain('DIGITEVEN');
        expect(ids).toContain('DIGITMATCH');
        expect(ids).toContain('RANGE');
        expect(ids).toContain('ONETOUCH');
        const higher = catalog.find(option => option.id === 'HIGHER');
        expect(higher?.label).toBe('Higher');
        expect(higher?.param_kind).toBe('barrier');
        expect(higher?.duration_bounds).toEqual([{ min: 5, min_unit: 't', max: 10, max_unit: 't' }]);
    });

    it('fills safe defaults for barrier and digit contracts', () => {
        const higher = catalog.find(option => option.id === 'HIGHER')!;
        const range = catalog.find(option => option.id === 'RANGE')!;
        const over = catalog.find(option => option.id === 'DIGITOVER')!;
        expect(speedDefaultsForOption(higher)).toEqual({ barrier: '+0.10', prediction: '5' });
        expect(speedDefaultsForOption(range).barrier).toBe('-0.10, +0.10');
        expect(speedDefaultsForOption(over)).toEqual({ barrier: '', prediction: '5' });
    });

    it('fits duration to the live contract range after a contract change', () => {
        const next = fitSpeedDuration(settings({ contract_a: 'HIGHER', contract_b: 'LOWER', duration: '2' }), catalog);
        expect(next.duration).toBe('5');
    });
});

describe('Speed Bot strategy selection', () => {
    it('independent uses only the initial contract and never switches to recovery', () => {
        const s = settings({ strategy: 'independent', martingale_enabled: false });
        expect(usesSecondContract(s)).toBe(false);
        expect(nextTradeLegs(s, 0, catalog).map(leg => leg.contract_type)).toEqual(['DIGITOVER']);
        expect(nextTradeLegs(s, 3, catalog).map(leg => leg.contract_type)).toEqual(['DIGITOVER']);
        expect(recoveryAfterResult(s, { step: 2 }, -1).state.step).toBe(0);
    });

    it('independent applies Martingale to the stake after a settled loss and resets after a win', () => {
        const s = settings({ strategy: 'independent', martingale_enabled: true, initial_stake: '1', recovery_multiplier: '2', max_recovery_steps: '3' });
        expect(recoveryProgression(s, catalog).map(row => row.stake_a)).toEqual([1, 2, 4, 8]);
        const loss = recoveryAfterResult(s, { step: 0 }, -1);
        expect(loss.state.step).toBe(1);
        expect(loss.note).toMatch(/Martingale step 1/);
        const win = recoveryAfterResult(s, loss.state, 0.9);
        expect(win.state.step).toBe(0);
        expect(win.note).toMatch(/Martingale reset/);
        expect(recoveryAfterResult(s, win.state, 0.9).state.step).toBe(0);
    });

    it('OVER/UNDER recovery starts with OVER 2, then UNDER 8 after a loss, then resets on a win', () => {
        const s = settings({ strategy: 'recovery', prediction_a: '2', prediction_b: '8' });
        const start = nextTradeLegs(s, 0, catalog);
        expect(start).toHaveLength(1);
        expect(start[0].label).toBe('Digit Over');
        expect(start[0].prediction).toBe('2');
        const recovery = nextTradeLegs(s, 1, catalog);
        expect(recovery).toHaveLength(1);
        expect(recovery[0].label).toBe('Digit Under');
        expect(recovery[0].prediction).toBe('8');

        const loss_1 = recoveryAfterResult(s, { step: 0 }, -1);
        expect(loss_1.state.step).toBe(1);
        expect(loss_1.stop_reason).toBeNull();
        const loss_2 = recoveryAfterResult(s, loss_1.state, -1);
        expect(loss_2.state.step).toBe(2);
        const win = recoveryAfterResult(s, loss_2.state, 0.8);
        expect(win.state.step).toBe(0);
        expect(win.note).toMatch(/reset/i);
    });

    it('supports the reversed strategy: initial UNDER 8, recovery OVER 2, with independent barriers', () => {
        const s = settings({
            strategy: 'recovery',
            contract_a: 'DIGITUNDER',
            prediction_a: '8',
            contract_b: 'DIGITOVER',
            prediction_b: '2',
            barrier_a: '',
            barrier_b: '',
            initial_stake: '2',
            recovery_stake: '1',
            martingale_enabled: false,
        });
        const start = nextTradeLegs(s, 0, catalog)[0];
        const recovery = nextTradeLegs(s, 1, catalog)[0];
        expect([start.label, start.prediction, start.stake]).toEqual(['Digit Under', '8', 2]);
        expect([recovery.label, recovery.prediction, recovery.stake]).toEqual(['Digit Over', '2', 1]);
    });

    it('both-direction together buys both configured directions on the same tick', () => {
        const s = settings({ strategy: 'both', both_relation: 'together', prediction_a: '2', prediction_b: '8' });
        const legs = nextTradeLegs(s, 0, catalog);
        expect(legs.map(leg => leg.label)).toEqual(['Digit Over', 'Digit Under']);
        expect(legs.every(leg => leg.stake === 1)).toBe(true);
    });

    it('both-direction recovery uses direction B only after a loss', () => {
        const s = settings({ strategy: 'both', both_relation: 'recovery' });
        expect(nextTradeLegs(s, 0, catalog).map(leg => leg.contract_type)).toEqual(['DIGITOVER']);
        expect(nextTradeLegs(s, 1, catalog).map(leg => leg.contract_type)).toEqual(['DIGITUNDER']);
    });
});

describe('Speed Bot martingale progression', () => {
    it('projects 1, 2, 4, 8, 16 for 1x base stake with a 2x multiplier', () => {
        const s = settings({
            strategy: 'recovery',
            initial_stake: '1',
            recovery_stake: '1',
            recovery_multiplier: '2',
            martingale_enabled: true,
            max_recovery_steps: '4',
        });
        const rows = recoveryProgression(s, catalog);
        expect(rows.map(row => row.stake_a)).toEqual([1, 2, 4, 8, 16]);
        expect(rows.map(row => row.total_stake)).toEqual([1, 2, 4, 8, 16]);
        expect(rows[4].cumulative_exposure).toBe(31);
    });

    it('uses the initial stake and configured multiplier after a loss', () => {
        const s = settings({
            strategy: 'recovery',
            initial_stake: '1',
            recovery_stake: '2',
            recovery_multiplier: '2.5',
            max_recovery_steps: '3',
        });
        expect(recoveryProgression(s, catalog).map(row => row.stake_a)).toEqual([1, 2.5, 6.25, 15.63]);
    });

    it('keeps a fixed recovery stake when the multiplier is off or fixed recovery is selected', () => {
        const off = settings({ strategy: 'recovery', martingale_enabled: false, recovery_stake: '2', max_recovery_steps: '2' });
        expect(recoveryProgression(off, catalog).map(row => row.stake_a)).toEqual([1, 2, 2]);
        const fixed = settings({ strategy: 'recovery', fixed_recovery: true, recovery_stake: '3', max_recovery_steps: '2' });
        expect(recoveryProgression(fixed, catalog).map(row => row.stake_a)).toEqual([1, 3, 3]);
    });

    it('applies recovery growth to both legs in both-together mode', () => {
        const s = settings({ strategy: 'both', both_relation: 'together', initial_stake: '1', recovery_multiplier: '2', max_recovery_steps: '2' });
        const rows = recoveryProgression(s, catalog);
        expect(rows.map(row => row.total_stake)).toEqual([2, 4, 8]);
        expect(rows[2].cumulative_exposure).toBe(14);
    });

    it('stops at the maximum recovery step by default', () => {
        const s = settings({ max_recovery_steps: '2', stop_after_max_steps: true });
        const at_max = recoveryAfterResult(s, { step: 2 }, -1);
        expect(at_max.stop_reason).toMatch(/Maximum recovery steps/);
    });

    it('caps the step and continues when stop-after-max is off', () => {
        const s = settings({ max_recovery_steps: '2', stop_after_max_steps: false, recovery_stake: '1', recovery_multiplier: '2' });
        const next = recoveryAfterResult(s, { step: 2 }, -1);
        expect(next.stop_reason).toBeNull();
        expect(next.state.step).toBe(2);
        expect(next.note).toMatch(/stays at the step 2 level/);
    });

    it('stops after a second consecutive recovery loss when continue is off', () => {
        const s = settings({ continue_after_consecutive_losses: false, max_recovery_steps: '5' });
        const next = recoveryAfterResult(s, { step: 1 }, -1);
        expect(next.stop_reason).toMatch(/Continue recovery/);
    });

    it('can keep the step after a win when reset is off', () => {
        const s = settings({ reset_after_win: false });
        expect(recoveryAfterResult(s, { step: 2 }, 1).state.step).toBe(2);
    });
});

describe('Speed Bot execution speed modes', () => {
    it('1 Tick skips exactly one tick, then evaluates the next tick', () => {
        expect([1, 2].map(tick => tickDecision('1', tick).evaluate)).toEqual([false, true]);
        expect(tickDecision('1', 1).skipped).toBe(true);
        expect(tickDecision('1', 2)).toEqual({ evaluate: true, skipped: false });
    });

    it('2 Ticks skips exactly two ticks, then evaluates the next tick', () => {
        expect([1, 2, 3].map(tick => tickDecision('2', tick).evaluate)).toEqual([false, false, true]);
    });

    it('3 Ticks skips exactly three ticks, then evaluates the next tick', () => {
        expect([1, 2, 3, 4].map(tick => tickDecision('3', tick).evaluate)).toEqual([false, false, false, true]);
    });

    it('maps old saved speed modes to 1 Tick and keeps valid 1, 2 and 3 values', () => {
        expect(migrateSpeedSettings({ speed_mode: 'continuous' }).speed_mode).toBe('1');
        expect(migrateSpeedSettings({ speed_mode: 'alternating' }).speed_mode).toBe('1');
        expect(migrateSpeedSettings({ speed_mode: '2' }).speed_mode).toBe('2');
        expect(migrateSpeedSettings({ speed_mode: '3' }).speed_mode).toBe('3');
        expect(migrateSpeedSettings({ speed_mode: '9' }).speed_mode).toBe('1');
        expect(DEFAULT_SPEED_SETTINGS.speed_mode).toBe('1');
    });
});

describe('Speed Bot limits', () => {
    const base = {
        session_pnl: 0,
        daily_pnl: 0,
        consecutive_losses: 0,
        trades_opened: 0,
        open_exposure: 0,
        new_exposure: 1,
        balance: 100,
    };

    it('allows a trade inside all limits', () => {
        expect(limitBreach(settings(), base)).toBeNull();
    });

    it('stops on session take profit, stop loss and daily limits', () => {
        const s = settings({ take_profit: '5', stop_loss: '5', daily_take_profit: '20', daily_stop_loss: '20' });
        expect(limitBreach(s, { ...base, session_pnl: 5.01 })).toMatch(/Session take profit/);
        expect(limitBreach(s, { ...base, session_pnl: -5 })).toMatch(/Session stop loss/);
        expect(limitBreach(s, { ...base, daily_pnl: 20 })).toMatch(/Daily take profit/);
        expect(limitBreach(s, { ...base, daily_pnl: -20 })).toMatch(/Daily stop loss/);
    });

    it('stops on consecutive losses, maximum trades, exposure and balance', () => {
        const s = settings({ max_consecutive_losses: '3', max_trades: '10', max_total_exposure: '10' });
        expect(limitBreach(s, { ...base, consecutive_losses: 3 })).toMatch(/Maximum consecutive losses/);
        expect(limitBreach(s, { ...base, trades_opened: 10 })).toMatch(/Maximum trades/);
        expect(limitBreach(s, { ...base, open_exposure: 9.5, new_exposure: 1 })).toMatch(/Maximum total exposure/);
        expect(limitBreach(s, { ...base, balance: 0.5, new_exposure: 1 })).toMatch(/account balance/);
        expect(limitBreach(s, { ...base, trades_opened: 8, pending_contracts: 2 })).toMatch(/Maximum trades/);
    });

    it('treats 0 as off for optional limits', () => {
        const s = settings({ take_profit: '0', stop_loss: '0', daily_take_profit: '0', daily_stop_loss: '0', max_consecutive_losses: '0', max_trades: '0' });
        expect(limitBreach(s, { ...base, session_pnl: 999, daily_pnl: -999, consecutive_losses: 99, trades_opened: 9999 })).toBeNull();
    });
});

describe('Speed Bot validation', () => {
    it('accepts the default recovery setup on a live catalog', () => {
        expect(validateSpeedSettings(settings(), validCtx)).toEqual([]);
    });

    it('requires login and a connection', () => {
        const errors = validateSpeedSettings(settings(), { ...validCtx, is_logged_in: false, is_connected: false, catalog: [] });
        expect(errors).toContain('Log in to a Deriv account to trade.');
        expect(errors).toContain('Deriv is not connected. No trade can be sent.');
    });

    it('checks digits, barriers and live duration ranges', () => {
        const errors = validateSpeedSettings(
            settings({ strategy: 'recovery', contract_a: 'HIGHER', barrier_a: '', contract_b: 'DIGITUNDER', prediction_b: '12', duration: '2' }),
            validCtx
        );
        expect(errors).toContain('Enter a barrier for Initial contract.');
        expect(errors.join(' ')).toContain('Recovery contract prediction digit must be from 0 to 9.');
        expect(errors.join(' ')).toContain('Initial contract (Higher) duration must be from 5 to 10 ticks.');
    });

    it('rejects a single-barrier contract with two barriers', () => {
        const errors = validateSpeedSettings(
            settings({ strategy: 'independent', contract_a: 'HIGHER', barrier_a: '-0.10, +0.10' }),
            validCtx
        );
        expect(errors.join(' ')).toContain('needs one barrier only');
    });

    it('requires two concurrent slots for both-direction together mode', () => {
        const errors = validateSpeedSettings(settings({ strategy: 'both', both_relation: 'together', max_concurrent: '1' }), validCtx);
        expect(errors.join(' ')).toContain('at least 2');
    });

    it('allows a large initial stake without an artificial recovery stake limit', () => {
        expect(validateSpeedSettings(settings({ initial_stake: '25', max_total_exposure: '100' }), validCtx)).toEqual([]);
        // An old saved cap below the initial stake is ignored, not a warning.
        const errors = validateSpeedSettings(
            settings({ initial_stake: '25', max_recovery_stake: '10', max_total_exposure: '100' }),
            validCtx
        );
        expect(errors.join(' ')).not.toMatch(/Initial stake is more than the maximum recovery stake/);
        expect(errors).toEqual([]);
        // A negative cap is still a bad number.
        expect(validateSpeedSettings(settings({ max_recovery_stake: '-5' }), validCtx).join(' ')).toContain(
            'Maximum recovery stake must be 0 or more'
        );
    });

    it('rejects a demo setting on a real account and a real setting on a demo account', () => {
        expect(validateSpeedSettings(settings({ account_mode: 'demo' }), { ...validCtx, is_virtual: false }).join(' ')).toContain('real account');
        expect(validateSpeedSettings(settings({ account_mode: 'real' }), validCtx).join(' ')).toContain('demo account');
    });
});

describe('Speed Bot assistant', () => {
    const base: TAssistantInput = {
        is_running: true,
        ws_status: 'live',
        last_tick_at: 1000,
        now: 2000,
        consecutive_losses: 0,
        max_consecutive_losses: 5,
        recovery_step: 0,
        max_recovery_steps: 3,
        session_pnl: 0,
        take_profit: 10,
        stop_loss: 10,
        daily_pnl: 0,
        daily_take_profit: 50,
        daily_stop_loss: 50,
        active_contracts: 0,
        max_concurrent: 3,
        total_trades: 0,
        winning_trades: 0,
        losing_trades: 0,
        last_execution_ms: null,
        recovery_active: false,
    };

    it('alerts when market data is stale', () => {
        const notes = assistantNotes({ ...base, now: 9000 });
        expect(notes.some(note => note.tone === 'danger' && /No new tick/.test(note.text))).toBe(true);
    });

    it('alerts on loss streak, recovery and safety limits approaching', () => {
        const notes = assistantNotes({
            ...base,
            consecutive_losses: 2,
            recovery_step: 2,
            recovery_active: true,
            session_pnl: -7.5,
            daily_pnl: 36,
        });
        const text = notes.map(note => note.text).join(' ');
        expect(text).toContain('losing streak: 2');
        expect(text).toContain('Recovery strategy is active');
        expect(text).toContain('75% of the session stop loss');
        expect(text).toContain('72% of the daily take profit');
    });

    it('gives a performance summary from settled results and never predicts digits', () => {
        const notes = assistantNotes({ ...base, total_trades: 4, winning_trades: 3, losing_trades: 1, session_pnl: 2.4 });
        const text = notes.map(note => note.text).join(' ');
        expect(text).toContain('4 trades bought, 3 wins, 1 losses, 75% win rate');
        expect(text.toLowerCase()).not.toContain('guaranteed win');
        expect(text.toLowerCase()).not.toContain('next digit');
    });
});
