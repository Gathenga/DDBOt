import {
    addBulkTrade,
    buildProposalRequest,
    calculateRisk,
    createBulkTrade,
    duplicateBulkTrade,
    formatApiError,
    getDurationUnits,
    PurchaseGuard,
    removeBulkTrade,
    setBulkTradeCount,
    RISK_PROFILES,
    summariseBulkTrades,
    TBulkTrade,
    updateBulkTrade,
    validateBulkTrades,
    validateInstrument,
} from '../trading-tools-utils';

const options = {
    is_connected: true,
    is_logged_in: true,
    balance: 1000,
    currency: 'USD',
};

const trade = (overrides: Partial<TBulkTrade> = {}): TBulkTrade => ({
    ...createBulkTrade(1),
    symbol: '1HZ100V',
    contract_type: 'CALL',
    stake: '10',
    duration: '5',
    duration_unit: 't',
    ...overrides,
});

describe('trading tools: contract types and validation', () => {
    it('limits the duration units of each contract type', () => {
        expect(getDurationUnits('CALL')).toContain('t');
        expect(getDurationUnits('ASIANU')).toEqual(['m', 'h', 'd']);
        expect(getDurationUnits('DIGITEVEN')).toEqual(['t', 'm']);
    });

    it('accepts a complete trade', () => {
        expect(validateInstrument(trade(), options)).toEqual([]);
    });

    it('rejects a missing market and a stake of zero', () => {
        const errors = validateInstrument(trade({ symbol: '', stake: '0' }), options);
        expect(errors).toContain('Select a market.');
        expect(errors).toContain('Enter a stake greater than 0.');
    });

    it('rejects a stake with more than 2 decimal places', () => {
        expect(validateInstrument(trade({ stake: '10.123' }), options)).toContain(
            'Use a whole stake or at most 2 decimal places.'
        );
    });

    it('rejects a stake above the balance', () => {
        expect(validateInstrument(trade({ stake: '1500' }), options)).toContain(
            'The stake is more than the account balance.'
        );
    });

    it('rejects a tick duration above 10 and a zero duration', () => {
        expect(validateInstrument(trade({ duration: '11', duration_unit: 't' }), options)).toContain(
            'A tick duration must be from 1 to 10 ticks.'
        );
        expect(validateInstrument(trade({ duration: '0' }), options)).toContain(
            'Enter a whole duration greater than 0.'
        );
    });

    it('rejects a duration unit the contract type does not use', () => {
        expect(validateInstrument(trade({ contract_type: 'ASIANU', duration_unit: 't' }), options)).toContain(
            'Asian Up does not use ticks.'
        );
    });

    it('needs a last-digit prediction for Over and Under', () => {
        expect(validateInstrument(trade({ contract_type: 'DIGITOVER', prediction: '12' }), options)).toContain(
            'Enter a last-digit prediction from 0 to 9.'
        );
        expect(
            validateInstrument(trade({ contract_type: 'DIGITOVER', prediction: '5' }), options)
        ).toEqual([]);
    });

    it('reports the connection and the login state', () => {
        const errors = validateInstrument(trade(), { ...options, is_connected: false, is_logged_in: false });
        expect(errors).toContain('Deriv is not connected. No trade can be sent.');
        expect(errors).toContain('Log in to a Deriv account to trade.');
    });
});

describe('trading tools: proposal request', () => {
    it('sends the entered stake, duration and contract type', () => {
        const request = buildProposalRequest(trade({ stake: '12.349' }), 'USD');
        expect(request).toMatchObject({
            proposal: 1,
            amount: 12.35,
            basis: 'stake',
            contract_type: 'CALL',
            currency: 'USD',
            duration: 5,
            duration_unit: 't',
            symbol: '1HZ100V',
        });
        expect(request.barrier).toBeUndefined();
    });

    it('adds the last-digit barrier for a digit contract', () => {
        const request = buildProposalRequest(
            trade({ contract_type: 'DIGITOVER', prediction: '4', duration: '2', duration_unit: 'm' }),
            'USD'
        );
        expect(request.barrier).toBe('4');
        expect(request.duration_unit).toBe('m');
    });

    it('never sends a fractional duration', () => {
        expect(buildProposalRequest(trade({ duration: '2.7' }), 'USD').duration).toBe(2);
    });
});

describe('trading tools: bulk configuration', () => {
    it('adds a trade and copies the market of the previous trade', () => {
        const trades = addBulkTrade([trade()]);
        expect(trades).toHaveLength(2);
        expect(trades[1].symbol).toBe('1HZ100V');
        expect(trades[1].id).not.toBe(trades[0].id);
    });

    it('stops at the maximum number of trades', () => {
        let trades = [trade()];
        for (let index = 0; index < 30; index += 1) trades = addBulkTrade(trades);
        expect(trades).toHaveLength(20);
    });

    it('duplicates a trade next to the original with a new id', () => {
        const trades = [trade({ id: 'trade-1', stake: '25' }), trade({ id: 'trade-2', stake: '40' })];
        const next = duplicateBulkTrade(trades, 'trade-1');
        expect(next).toHaveLength(3);
        expect(next[0].id).toBe('trade-1');
        expect(next[1].stake).toBe('25');
        expect(next[1].id).not.toBe('trade-1');
        expect(next[2].id).toBe('trade-2');
    });

    it('removes a trade and updates one trade only', () => {
        const trades = [trade({ id: 'trade-1' }), trade({ id: 'trade-2', stake: '20' })];
        expect(removeBulkTrade(trades, 'trade-1')).toHaveLength(1);
        const updated = updateBulkTrade(trades, 'trade-2', { stake: '30' });
        expect(updated[1].stake).toBe('30');
        expect(updated[0].stake).toBe('10');
    });

    it('sets the number of trades and copies the first trade settings', () => {
        const first = trade({ id: 'trade-1', stake: '25', duration: '3' });
        const next = setBulkTradeCount([first], 4);
        expect(next).toHaveLength(4);
        expect(next[0].stake).toBe('25');
        expect(next[3].stake).toBe('25');
        expect(next[3].duration).toBe('3');
        expect(new Set(next.map(item => item.id)).size).toBe(4);
        expect(summariseBulkTrades(next, options).count).toBe(4);
    });

    it('clamps the number of trades to the allowed range', () => {
        const trades = [trade({ id: 'trade-1' }), trade({ id: 'trade-2' }), trade({ id: 'trade-3' })];
        expect(setBulkTradeCount(trades, 1)).toHaveLength(1);
        expect(setBulkTradeCount(trades, 0)).toHaveLength(1);
        expect(setBulkTradeCount([trade()], 99)).toHaveLength(20);
        expect(setBulkTradeCount([trade()], 'abc')).toHaveLength(1);
    });

    it('sums the stake and the estimated maximum exposure', () => {
        const trades = [trade({ id: 'trade-1', stake: '10' }), trade({ id: 'trade-2', stake: '15.5' })];
        const summary = summariseBulkTrades(trades, options);
        expect(summary.count).toBe(2);
        expect(summary.ready_count).toBe(2);
        expect(summary.total_stake).toBe(25.5);
        expect(summary.max_exposure).toBe(25.5);
    });

    it('blocks a batch that is more than the balance', () => {
        const trades = [trade({ id: 'trade-1', stake: '700' }), trade({ id: 'trade-2', stake: '700' })];
        const result = validateBulkTrades(trades, options);
        expect(result.ok).toBe(false);
        expect(result.errors).toContain('The total stake is more than the account balance.');
        expect(result.balance_after).toBeNull();
    });

    it('reports each bad trade and keeps the good one', () => {
        const trades = [
            trade({ id: 'trade-1' }),
            trade({ id: 'trade-2', symbol: '' }),
        ];
        const result = validateBulkTrades(trades, options);
        expect(result.ok).toBe(false);
        expect(Object.keys(result.trade_errors)).toEqual(['trade-2']);
        expect(result.trade_errors['trade-2']).toContain('Select a market.');
        expect(result.trade_errors['trade-1']).toBeUndefined();
    });

    it('blocks an empty configuration and an offline batch', () => {
        expect(validateBulkTrades([], options).errors).toContain('Add at least one trade configuration.');
        const offline = validateBulkTrades([trade()], { ...options, is_connected: false });
        expect(offline.ok).toBe(false);
        expect(offline.errors).toContain('Deriv is not connected. No trade can be sent.');
    });

    it('gives the balance that remains after the batch', () => {
        const result = validateBulkTrades([trade()], options);
        expect(result.ok).toBe(true);
        expect(result.balance_after).toBe(990);
    });
});

describe('trading tools: duplicate submission guard', () => {
    it('locks a trade id once until it is released', () => {
        const guard = new PurchaseGuard();
        expect(guard.tryLock('trade-1')).toBe(true);
        expect(guard.tryLock('trade-1')).toBe(false);
        expect(guard.isLocked('trade-1')).toBe(true);
        guard.release('trade-1');
        expect(guard.tryLock('trade-1')).toBe(true);
    });

    it('never locks an empty id', () => {
        const guard = new PurchaseGuard();
        expect(guard.tryLock('')).toBe(false);
    });
});

describe('trading tools: error messages', () => {
    it('reads a Deriv error message', () => {
        expect(formatApiError({ error: { code: 'InvalidContractType', message: 'Invalid contract type' } })).toBe(
            'Invalid contract type'
        );
    });

    it('falls back to a code and then to a safe message', () => {
        expect(formatApiError({ error: { code: 'RateLimit' } })).toBe('RateLimit');
        expect(formatApiError(undefined)).toBe('The request failed. The server gave no reason.');
        expect(formatApiError({})).toBe('The request failed. Check the connection and the trade details.');
    });
});

describe('risk calculator: profiles', () => {
    it('has transparent presets', () => {
        expect(RISK_PROFILES.map(profile => profile.risk_percentage)).toEqual([1, 2, 5, null]);
        expect(
            RISK_PROFILES.every(
                profile => profile.description.toLowerCase().includes('not a guarantee') || profile.id === 'custom'
            )
        ).toBe(true);
    });
});

describe('risk calculator: calculations', () => {
    const base = {
        balance: 1000,
        available_amount: 500,
        risk_percentage: 2,
        desired_stake: 100,
        stake_mode: 'percent' as const,
        payout: 190,
        take_profit: 50,
        max_loss: 40,
    };

    it('uses the risk percentage for the suggested stake', () => {
        const result = calculateRisk(base);
        expect(result.valid).toBe(true);
        expect(result.risk_budget).toBe(20);
        expect(result.suggested_stake).toBe(20);
        expect(result.risk_amount).toBe(20);
        expect(result.potential_loss).toBe(20);
    });

    it('calculates the payout profit, the loss and the reward ratio', () => {
        const result = calculateRisk(base);
        expect(result.potential_payout).toBe(190);
        expect(result.potential_profit).toBe(170);
        expect(result.risk_reward).toBe(8.5);
    });

    it('caps a fixed stake at the available amount and the maximum loss', () => {
        const result = calculateRisk({ ...base, stake_mode: 'fixed', desired_stake: 500, max_loss: 40 });
        expect(result.suggested_stake).toBe(40);
        expect(result.warnings).toContain('A limit reduced the stake. The stake is never increased.');
    });

    it('never increases a stake above the desired value', () => {
        const result = calculateRisk({ ...base, stake_mode: 'fixed', desired_stake: 5, max_loss: 100 });
        expect(result.suggested_stake).toBe(5);
    });

    it('warns when the stake is above the risk limit', () => {
        const result = calculateRisk({ ...base, stake_mode: 'fixed', desired_stake: 100, max_loss: 0 });
        expect(result.suggested_stake).toBe(100);
        expect(result.warnings[0]).toContain('risk limit');
    });

    it('counts the consecutive losses the limits allow', () => {
        const result = calculateRisk({ ...base, stake_mode: 'fixed', desired_stake: 10, max_loss: 45 });
        expect(result.losses_tolerated).toBe(4);
    });

    it('shows the account exposure as a percentage', () => {
        expect(calculateRisk({ ...base, stake_mode: 'fixed', desired_stake: 50, max_loss: 0 }).account_exposure).toBe(5);
    });

    it('leaves the payout empty when there is no quote', () => {
        const result = calculateRisk({ ...base, payout: '' });
        expect(result.valid).toBe(true);
        expect(result.potential_payout).toBeNull();
        expect(result.potential_profit).toBeNull();
        expect(result.risk_reward).toBeNull();
        expect(result.has_payout_quote).toBe(false);
    });

    it('rejects a zero balance, a bad risk percentage and a zero stake', () => {
        const result = calculateRisk({ ...base, balance: 0, risk_percentage: 0, desired_stake: 0, stake_mode: 'fixed' });
        expect(result.valid).toBe(false);
        expect(result.errors).toContain('Enter an account balance greater than 0.');
        expect(result.errors).toContain('Enter a risk percentage from 0.01% to 100%.');
        expect(result.errors).toContain('Enter a desired stake greater than 0.');
    });

    it('warns when the available amount is above the balance', () => {
        const result = calculateRisk({ ...base, available_amount: 2000 });
        expect(result.warnings).toContain('The amount available is more than the balance. The balance is used.');
    });

    it('warns when one win misses the take-profit target', () => {
        const result = calculateRisk({ ...base, payout: 25, take_profit: 100 });
        expect(result.warnings).toContain('One win does not reach the take-profit target.');
    });

    it('warns when the payout is not more than the stake', () => {
        const result = calculateRisk({ ...base, payout: 15 });
        expect(result.potential_profit).toBe(-5);
        expect(result.warnings).toContain('The payout is not more than the stake. There is no profit at this price.');
    });

    it('rejects negative loss and take-profit values', () => {
        const result = calculateRisk({ ...base, max_loss: -5, take_profit: -1 });
        expect(result.errors).toContain('The maximum loss cannot be negative.');
        expect(result.errors).toContain('The take-profit target cannot be negative.');
    });
});
