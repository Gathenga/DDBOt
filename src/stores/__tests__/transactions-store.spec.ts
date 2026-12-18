import { TContractInfo } from '../../components/summary/summary-card.types';
import { transaction_elements } from '../../constants/transactions';
import { computeStatistics, isContractSettled, normaliseContract, toNumber } from '../transactions-store';

// Shapes copied from real Deriv proposal_open_contract responses.
const buy_event = {
    contract_id: 1001,
    buy_price: 1,
    payout: 1.9,
    transaction_ids: { buy: 5551001 },
    date_start: 1797591983,
    purchase_time: 1797591983,
    status: 'open',
    contract_type: 'CALL',
    underlying_symbol: '1HZ100V',
    currency: 'USD',
} as unknown as TContractInfo;

const final_event = {
    contract_id: 1001,
    status: 'won',
    is_sold: 1,
    profit: '0.90',
    buy_price: '1.00',
    payout: '1.9',
    sell_price: '1.90',
    entry_spot: '2308.22',
    entry_spot_time: 1797591984,
    exit_spot: '2308.52',
    exit_spot_time: 1797591985,
    purchase_time: 1797591983,
    sell_time: 1797591985,
    date_start: 1797591983,
    transaction_ids: { buy: 5551001, sell: 5551002 },
    currency: 'USD',
} as unknown as TContractInfo;

describe('transaction accounting', () => {
    it('converts Deriv text amounts to numbers', () => {
        expect(toNumber('1.90')).toBe(1.9);
        expect(toNumber('-1.00')).toBe(-1);
        expect(toNumber(undefined)).toBeUndefined();
        expect(toNumber('')).toBeUndefined();
    });

    it('reads entry and exit spots from entry_spot and exit_spot', () => {
        const contract = normaliseContract(final_event);
        expect(contract.entry_tick).toBe('2308.22');
        expect(contract.exit_tick).toBe('2308.52');
        expect(contract.buy_price).toBe(1);
        expect(contract.sell_price).toBe(1.9);
        expect(contract.payout).toBe(1.9);
        expect(contract.profit).toBeCloseTo(0.9, 8);
        expect(contract.is_completed).toBe(true);
        expect(contract.entry_tick_time).toBeTruthy();
        expect(contract.exit_tick_time).toBeTruthy();
        expect(contract.purchase_time_display).not.toContain('1970');
        expect(contract.purchase_time_display).not.toContain('58933');
        expect(contract.purchase_time_display).toContain('2026-12-18');
        expect(contract.settlement_time_display).toBeTruthy();
    });

    it('keeps an open contract open and does not invent an exit spot', () => {
        const contract = normaliseContract({ ...buy_event, status: 'open', entry_spot: '2308.22' });
        expect(isContractSettled(contract)).toBe(false);
        expect(contract.is_completed).toBe(false);
        expect(contract.profit).toBe(0);
        expect(contract.entry_tick).toBe('2308.22');
        expect(contract.exit_tick).toBeUndefined();
        expect(contract.payout).toBe(1.9);
        expect(contract.settlement_time_display).toBeUndefined();
    });

    it('does not show a provisional exit spot before the contract is sold', () => {
        const contract = normaliseContract({
            ...final_event,
            status: 'open',
            is_sold: 0,
            profit: '-1.00',
            exit_spot: '2273.38',
            sell_price: undefined,
        } as unknown as TContractInfo);
        expect(contract.is_completed).toBe(false);
        expect(contract.exit_tick).toBeUndefined();
        expect(contract.profit).toBe(0);
        expect(contract.entry_tick).toBe('2308.22');
    });

    it('merges partial updates of the same contract and keeps earlier fields', () => {
        const opened = normaliseContract(buy_event);
        const with_entry = normaliseContract({ ...buy_event, entry_tick: '2308.22' }, opened);
        const settled = normaliseContract(final_event, with_entry);
        expect(settled.contract_id).toBe(1001);
        expect(settled.transaction_ids?.buy).toBe(5551001);
        expect(settled.transaction_ids?.sell).toBe(5551002);
        expect(settled.entry_tick).toBe('2308.22');
        expect(settled.exit_tick).toBe('2308.52');
        expect(settled.profit).toBeCloseTo(0.9, 8);
    });

    it('calculates profit from sell price when Deriv omits profit', () => {
        const contract = normaliseContract({
            ...final_event,
            profit: undefined,
            status: 'lost',
            sell_price: '0',
        } as unknown as TContractInfo);
        expect(contract.profit).toBe(-1);
    });

    it('counts each settled contract once and separates open stake from settled stake', () => {
        const win = normaliseContract(final_event);
        const loss = normaliseContract({
            ...final_event,
            contract_id: 1002,
            status: 'lost',
            profit: '-1.00',
            sell_price: '0.00',
            transaction_ids: { buy: 5551003, sell: 5551004 },
        } as unknown as TContractInfo);
        const open = normaliseContract({
            ...buy_event,
            contract_id: 1003,
            status: 'open',
            transaction_ids: { buy: 5551005 },
        });

        const rows = [
            { type: transaction_elements.CONTRACT, data: win },
            { type: transaction_elements.CONTRACT, data: win }, // duplicate settlement event
            { type: transaction_elements.CONTRACT, data: loss },
            { type: transaction_elements.CONTRACT, data: loss }, // duplicate settlement event
            { type: transaction_elements.CONTRACT, data: open },
            { type: transaction_elements.DIVIDER, data: 'run-1' },
        ];

        const stats = computeStatistics(rows);
        expect(stats.number_of_runs).toBe(2);
        expect(stats.won_contracts).toBe(1);
        expect(stats.lost_contracts).toBe(1);
        expect(stats.total_stake).toBeCloseTo(2, 8);
        expect(stats.total_payout).toBeCloseTo(1.9, 8);
        expect(stats.total_profit).toBeCloseTo(-0.1, 8);
        expect(stats.realised_profit).toBeCloseTo(-0.1, 8);
        expect(stats.open_contracts).toBe(1);
        expect(stats.open_stake).toBeCloseTo(1, 8);
    });

    it('keeps total profit equal to total payout minus total stake', () => {
        const win = normaliseContract({ ...final_event, profit: '0.90' } as unknown as TContractInfo);
        const loss = normaliseContract({
            ...final_event,
            contract_id: 1002,
            status: 'lost',
            profit: '-1.00',
            sell_price: '0.00',
        } as unknown as TContractInfo);
        const stats = computeStatistics([
            { type: transaction_elements.CONTRACT, data: win },
            { type: transaction_elements.CONTRACT, data: loss },
        ]);
        expect(stats.total_profit).toBeCloseTo(stats.total_payout - stats.total_stake, 8);
    });
});
