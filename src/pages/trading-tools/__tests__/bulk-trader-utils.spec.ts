import {
    buildBulkInstrument,
    BULK_DEFAULT_CONCURRENT,
    BULK_MAX_CONCURRENT,
    bulkConfirmationSpanMs,
    clampBulkConcurrency,
    normalisePrediction,
    offeredBulkContracts,
    summariseBulkBatch,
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

    it('clamps the concurrent request limit', () => {
        expect(BULK_DEFAULT_CONCURRENT).toBe(20);
        expect(clampBulkConcurrency(12)).toBe(12);
        expect(clampBulkConcurrency(0)).toBe(1);
        expect(clampBulkConcurrency(999)).toBe(BULK_MAX_CONCURRENT);
        expect(clampBulkConcurrency('bad')).toBe(BULK_DEFAULT_CONCURRENT);
    });

    it('accepts converted stakes with two decimal places without float errors', () => {
        expect(validateBulkSetup({ ...setup, stake_display: '130.36' }, options)).toEqual([]);
        expect(validateBulkSetup({ ...setup, stake_display: '130.3' }, options)).toEqual([]);
        expect(validateBulkSetup({ ...setup, stake_display: '130.365' }, options).join(' ')).toContain(
            '2 decimal places'
        );
    });

    it('validates that a signed-in account has a usable balance', () => {
        expect(validateBulkSetup(setup, { ...options, balance_native: 0 }).join(' ')).toContain('balance');
        expect(validateBulkSetup(setup, { ...options, is_logged_in: false, balance_native: 0 }).join(' ')).toContain(
            'Sign in'
        );
    });

    it('summarises submitted, purchased, rejected and settled contracts independently', () => {
        const items = [
            { status: 'bought' as const, purchase: { contract_id: 1, buy_price: 1 }, buy_attempts: 1, confirmed_at: 100 },
            { status: 'bought' as const, purchase: { contract_id: 2, buy_price: 1 }, buy_attempts: 1, confirmed_at: 160 },
            { status: 'bought' as const, purchase: { contract_id: 3, buy_price: 1 }, buy_attempts: 1, confirmed_at: 220 },
            { status: 'failed' as const, buy_attempts: 1 },
            { status: 'cancelled' as const },
        ];
        const summary = summariseBulkBatch(items, {
            1: { is_sold: true, status: 'won', payout: 2, profit: 1 },
            2: { is_sold: true, status: 'lost', payout: 0, profit: -1 },
        });
        expect(summary.requested).toBe(5);
        expect(summary.submitted).toBe(4);
        expect(summary.bought).toBe(3);
        expect(summary.failed).toBe(1);
        expect(summary.cancelled).toBe(1);
        expect(summary.pending).toBe(0);
        expect(summary.settled).toBe(2);
        expect(summary.open).toBe(1);
        expect(summary.total_stake).toBe(3);
        expect(summary.total_payout).toBe(2);
        expect(summary.total_profit).toBe(0);
        expect(bulkConfirmationSpanMs(items)).toBe(120);
    });
});
