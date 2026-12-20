import {
    buildBulkInstrument,
    normalisePrediction,
    offeredBulkContracts,
    validateBulkSetup,
} from '../bulk-trader/bulk-trader-utils';

const offers = [
    { contract_type: 'DIGITOVER', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITUNDER', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'CALL', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITOVER', min_duration: '1d', max_duration: '30d' },
    { contract_type: 'NOT_A_REAL_TYPE', min_duration: '1t', max_duration: '10t' },
    { contract_type: 'DIGITMATCH', min_duration: '5t', max_duration: '10t' },
];

const options = {
    balance_native: 810,
    native_currency: 'USD',
    stake_native: 1.3,
    is_logged_in: true,
    is_connected: true,
};

const setup = {
    symbol: 'R_100',
    contract_type: 'DIGITOVER',
    prediction: '2',
    barrier: '+0.10',
    ticks: '5',
    stake_display: '10',
    trades: 5,
};

describe('Bulk Trader helpers', () => {
    it('lists only real tick contracts that Deriv offers for the market', () => {
        const list = offeredBulkContracts(offers).map(item => item.value);
        expect(list).toContain('DIGITOVER');
        expect(list).toContain('DIGITUNDER');
        expect(list).toContain('CALL');
        expect(list).not.toContain('NOT_A_REAL_TYPE');
        // DIGITMATCH is offered only from 5 ticks; it is still a tick contract.
        expect(list).toContain('DIGITMATCH');
        expect(list).not.toContain('DIGITEVEN');
    });

    it('keeps predictions inside the contract limits', () => {
        expect(normalisePrediction('DIGITOVER', '12')).toBe('8');
        expect(normalisePrediction('DIGITUNDER', '0')).toBe('1');
        expect(normalisePrediction('DIGITMATCH', '-4')).toBe('0');
        expect(normalisePrediction('CALL', '7')).toBe('');
    });

    it('validates stake, exposure and the convertible native stake', () => {
        expect(validateBulkSetup(setup, options)).toEqual([]);
        expect(validateBulkSetup({ ...setup, trades: 1000 }, options).join(' ')).toContain('Number of trades');
        expect(validateBulkSetup({ ...setup, prediction: '9' }, options).join(' ')).toContain('Over needs');
        expect(
            validateBulkSetup({ ...setup, trades: 1000 }, { ...options, balance_native: 10 }).length
        ).toBeGreaterThan(0);
        expect(validateBulkSetup(setup, { ...options, stake_native: null }).join(' ')).toContain('exchange rate');
    });

    it('sends only the native stake and the matching barrier to Deriv', () => {
        const over = buildBulkInstrument(setup, 1.3);
        expect(over.stake).toBe('1.3');
        expect(over.prediction).toBe('2');
        expect(over.duration).toBe('5');
        expect(over.duration_unit).toBe('t');
        const higher = buildBulkInstrument({ ...setup, contract_type: 'HIGHER', barrier: '+0.25' }, 1.3);
        expect(higher.barrier).toBe('+0.25');
        expect(higher.prediction).toBe('');
    });
});
