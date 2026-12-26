import {
    adaptiveSide,
    buildAdaptiveCatalog,
    contractPriceBias,
    DEFAULT_ADAPTIVE_SETTINGS,
    evaluateWinSetup,
    identifyWinner,
    recoveryAfterFollow,
    shouldReassess,
    stakeForSide,
    TAdaptiveSettings,
    toHedgerSettings,
    validateAdaptiveSettings,
} from '../adaptive-hedge-model';
import { buildContractCatalog } from '@/pages/auto-hedger/hedger-model';

const make = (overrides: Partial<TAdaptiveSettings> = {}): TAdaptiveSettings => ({
    ...DEFAULT_ADAPTIVE_SETTINGS,
    symbol: 'R_100',
    contract_a: 'CALL',
    contract_b: 'PUT',
    stake_a: '1',
    stake_b: '1',
    duration: '5',
    duration_unit: 't',
    ...overrides,
});

const catalog = buildAdaptiveCatalog([
    { contract_type: 'CALL', contract_category: 'callput', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'PUT', contract_category: 'callput', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'HIGHER', contract_category: 'higherlower', min_duration: '5t', max_duration: '10t' },
    { contract_type: 'LOWER', contract_category: 'higherlower', min_duration: '5t', max_duration: '10t' },
    { contract_type: 'DIGITEVEN', contract_category: 'digits', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITODD', contract_category: 'digits', min_duration: '1t', max_duration: '10t' },
]);

describe('Adaptive Hedge AI winner detection', () => {
    it('selects Contract A when A wins and B loses', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: true, b_won: false, attempts: 1 }, 'repeat_discovery', null);
        expect(result.winner).toBe('A');
        expect(result.action).toBe('follow');
        expect(result.ambiguous).toBe(false);
    });

    it('selects Contract B when B wins and A loses', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: false, b_won: true, attempts: 1 }, 'repeat_discovery', null);
        expect(result.winner).toBe('B');
        expect(result.action).toBe('follow');
    });

    it('does not pick a winner when both contracts win', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: true, b_won: true, attempts: 1 }, 'repeat_discovery', null);
        expect(result.winner).toBe('none');
        expect(result.ambiguous).toBe(true);
        expect(result.action).toBe('repeat');
    });

    it('does not pick a winner when both contracts lose', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: false, b_won: false, attempts: 1 }, 'follow_a', null);
        expect(result.winner).toBe('A');
        expect(result.action).toBe('follow');
        expect(result.ambiguous).toBe(true);
    });

    it('uses the configured rule for an unclear result', () => {
        expect(
            identifyWinner({ a_bought: true, b_bought: true, a_won: true, b_won: true, attempts: 1 }, 'follow_b', null).winner
        ).toBe('B');
        expect(
            identifyWinner({ a_bought: true, b_bought: true, a_won: false, b_won: false, attempts: 1 }, 'follow_previous', 'B').winner
        ).toBe('B');
        expect(
            identifyWinner({ a_bought: true, b_bought: true, a_won: false, b_won: false, attempts: 1 }, 'stop', 'A').action
        ).toBe('stop');
    });

    it('stops safely after three unclear discovery attempts when there is no previous winner', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: true, b_won: true, attempts: 3 }, 'repeat_discovery', null);
        expect(result.action).toBe('stop');
        expect(result.winner).toBe('none');
    });

    it('keeps the previous winner after three unclear attempts when one exists', () => {
        const result = identifyWinner({ a_bought: true, b_bought: true, a_won: true, b_won: true, attempts: 3 }, 'repeat_discovery', 'A');
        expect(result.action).toBe('follow');
        expect(result.winner).toBe('A');
    });

    it('handles a single filled contract: a clear win selects that side, a loss is unclear', () => {
        expect(
            identifyWinner({ a_bought: true, b_bought: false, a_won: true, b_won: false, attempts: 1 }, 'repeat_discovery', null).winner
        ).toBe('A');
        expect(
            identifyWinner({ a_bought: true, b_bought: false, a_won: false, b_won: false, attempts: 1 }, 'repeat_discovery', null).action
        ).toBe('repeat');
    });
});

describe('Adaptive Hedge AI martingale on the active side only', () => {
    it('calculates the next stake from the recovery step', () => {
        const settings = make({ stake_a: '2', stake_b: '5', multiplier: '2', max_steps: '4', max_stake: '50' });
        expect([0, 1, 2, 3].map(step => stakeForSide(settings, 'A', step))).toEqual([2, 4, 8, 16]);
        expect(stakeForSide(settings, 'B', 2)).toBe(20);
    });

    it('caps the recovery stake at the maximum stake', () => {
        const settings = make({ stake_a: '1', multiplier: '3', max_steps: '5', max_stake: '10' });
        expect(stakeForSide(settings, 'A', 3)).toBe(10);
    });

    it('uses a fixed stake when martingale is off', () => {
        const settings = make({ martingale_enabled: false, multiplier: '3' });
        expect(stakeForSide(settings, 'A', 3)).toBe(1);
    });

    it('increases the step only after a settled loss and resets after a win', () => {
        const settings = make({ multiplier: '2', max_steps: '3', reset_after_win: true });
        const loss1 = recoveryAfterFollow(settings, 0, -1);
        expect(loss1.step).toBe(1);
        expect(loss1.stop_reason).toBeNull();
        const loss2 = recoveryAfterFollow(settings, 1, -2);
        expect(loss2.step).toBe(2);
        const win = recoveryAfterFollow(settings, 2, 4);
        expect(win.step).toBe(0);
        expect(win.note).toMatch(/reset/i);
    });

    it('stops safely at the maximum recovery step', () => {
        const settings = make({ max_steps: '2' });
        expect(recoveryAfterFollow(settings, 1, -2).step).toBe(2);
        const stop = recoveryAfterFollow(settings, 2, -4);
        expect(stop.stop_reason).toMatch(/Maximum recovery steps/);
    });

    it('keeps the step after a win when reset after win is off', () => {
        const settings = make({ reset_after_win: false });
        expect(recoveryAfterFollow(settings, 2, 4).step).toBe(2);
    });

    it('does not increase the stake when recovery after loss is off', () => {
        const settings = make({ recovery_after_loss: false });
        expect(recoveryAfterFollow(settings, 1, -1).step).toBe(1);
    });
});

describe('Adaptive Hedge AI modes', () => {
    it('reassesses after the configured number of winner-following trades', () => {
        const settings = make({ mode: 'rehedge', follow_trades: '3' });
        expect(shouldReassess(settings, { follow_since_discovery: 2, consecutive_follow_losses: 0, pending_reassess: false })).toBeNull();
        expect(shouldReassess(settings, { follow_since_discovery: 3, consecutive_follow_losses: 0, pending_reassess: false })).toMatch(/Reassessment/);
    });

    it('switches winner after the configured consecutive follower losses', () => {
        const settings = make({ mode: 'switching', switch_after_losses: '2', follow_trades: '1' });
        expect(shouldReassess(settings, { follow_since_discovery: 5, consecutive_follow_losses: 1, pending_reassess: false })).toBeNull();
        expect(shouldReassess(settings, { follow_since_discovery: 5, consecutive_follow_losses: 2, pending_reassess: false })).toMatch(/switching/i);
    });

    it('never reassesses in winner-follow mode', () => {
        const settings = make({ mode: 'winner_follow' });
        expect(shouldReassess(settings, { follow_since_discovery: 99, consecutive_follow_losses: 99, pending_reassess: true })).toBeNull();
    });

    it('autonomous mode uses both reassessment triggers', () => {
        const settings = make({ mode: 'autonomous', follow_trades: '2', switch_after_losses: '3' });
        expect(shouldReassess(settings, { follow_since_discovery: 2, consecutive_follow_losses: 0, pending_reassess: false })).toMatch(/Reassessment/);
        expect(shouldReassess(settings, { follow_since_discovery: 1, consecutive_follow_losses: 3, pending_reassess: false })).toMatch(/switching/i);
    });
});

describe('Adaptive Hedge AI win filter', () => {
    it('maps contract types to their helpful price direction', () => {
        expect(contractPriceBias('CALL')).toBe('up');
        expect(contractPriceBias('HIGHER')).toBe('up');
        expect(contractPriceBias('PUT')).toBe('down');
        expect(contractPriceBias('LOWER')).toBe('down');
        expect(contractPriceBias('DIGITEVEN')).toBe('neutral');
        expect(DEFAULT_ADAPTIVE_SETTINGS.win_filter).toBe(true);
    });

    it('passes CALL only when the last three ticks are strictly rising', () => {
        expect(evaluateWinSetup('CALL', [100.0, 100.1, 100.2]).pass).toBe(true);
        expect(evaluateWinSetup('CALL', [100.2, 100.1, 100.0]).pass).toBe(false);
        expect(evaluateWinSetup('CALL', [100.0, 100.1, 100.1]).pass).toBe(false);
        expect(evaluateWinSetup('CALL', [100.0, 100.1]).pass).toBe(false);
    });

    it('passes PUT only when the last three ticks are strictly falling', () => {
        expect(evaluateWinSetup('PUT', [100.2, 100.1, 100.0]).pass).toBe(true);
        expect(evaluateWinSetup('PUT', [100.0, 100.1, 100.2]).pass).toBe(false);
        expect(evaluateWinSetup('PUT', [100.2, 100.1, 100.1]).pass).toBe(false);
    });

    it('lets non-directional contract types pass', () => {
        expect(evaluateWinSetup('DIGITEVEN', []).pass).toBe(true);
        expect(evaluateWinSetup('DIGITODD', [100.0]).pass).toBe(true);
        expect(contractPriceBias('DIGITOVER')).toBe('neutral');
    });
});

describe('Adaptive Hedge AI validation and contract mapping', () => {
    const ctx = { is_connected: true, is_logged_in: true, balance: 1000, is_virtual: true, catalog };

    it('accepts a valid Rise/Fall discovery configuration', () => {
        expect(validateAdaptiveSettings(make(), ctx)).toEqual([]);
    });

    it('accepts independent digit contracts such as Even and Odd', () => {
        const settings = make({ contract_a: 'DIGITEVEN', contract_b: 'DIGITODD' });
        expect(validateAdaptiveSettings(settings, ctx)).toEqual([]);
    });

    it('accepts Higher and Lower with barriers', () => {
        const settings = make({ contract_a: 'HIGHER', contract_b: 'LOWER', barrier_a: '+0.10', barrier_b: '-0.10' });
        expect(validateAdaptiveSettings(settings, ctx)).toEqual([]);
    });

    it('rejects a missing barrier and a pair stake above exposure', () => {
        const missing = validateAdaptiveSettings(make({ contract_a: 'HIGHER', contract_b: 'LOWER', barrier_a: '', barrier_b: '-0.10' }), ctx);
        expect(missing.join(' ')).toMatch(/barrier for Contract A/);
        const exposure = validateAdaptiveSettings(make({ stake_a: '9', stake_b: '9', max_exposure: '10' }), ctx);
        expect(exposure.join(' ')).toMatch(/maximum total exposure/i);
    });

    it('rejects a real account when demo mode is selected', () => {
        const errors = validateAdaptiveSettings(make({ account_mode: 'demo' }), { ...ctx, is_virtual: false });
        expect(errors.join(' ')).toMatch(/real account/);
    });

    it('maps HIGHER/LOWER barriers and digit predictions into the shared side shape', () => {
        const higher = adaptiveSide(make({ contract_a: 'HIGHER', barrier_a: '+0.20' }), 'A', catalog);
        expect(higher.contract_type).toBe('HIGHER');
        expect(higher.param_kind).toBe('barrier');
        expect(higher.barrier).toBe('+0.20');
        const odd = adaptiveSide(make({ contract_b: 'DIGITODD' }), 'B', catalog);
        expect(odd.param_kind).toBe('none');
        expect(odd.label).toBe('Odd');
    });

    it('keeps discovery stakes as base stakes in the shared hedger settings', () => {
        const hedger = toHedgerSettings(make({ stake_a: '3', stake_b: '4' }));
        expect(hedger.stake_a).toBe('3');
        expect(hedger.stake_b).toBe('4');
        expect(hedger.equal_stake).toBe(false);
    });

    it('builds the contract catalog from live offers', () => {
        const built = buildContractCatalog([{ contract_type: 'CALL' }, { contract_type: 'PUT' }]);
        expect(built.map(option => option.contract_type).sort()).toEqual(['CALL', 'PUT']);
    });
});
