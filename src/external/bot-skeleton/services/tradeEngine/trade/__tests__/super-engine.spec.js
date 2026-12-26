import {
    beginExecutionSession,
    beginExecutionTiming,
    endExecutionSession,
    getExecutionStatsSnapshotForTests,
    markContractOpened,
    markContractSettled,
    processIncomingTick,
    setExecutionMode,
    setMaxOpenContracts,
    setPurchasePending,
} from '@/utils/execution-mode';
import { api_base } from '../../../api/api-base';
import TradeEngine from '../index';
import OpenContract from '../OpenContract';
import Purchase from '../Purchase';

jest.mock('../../../api/api-base', () => ({
    api_base: {
        api: {
            send: jest.fn(),
            onMessage: jest.fn(() => ({ subscribe: jest.fn(() => ({ unsubscribe: jest.fn() })) })),
        },
        is_running: true,
        account_info: { currency: 'USD', loginid: 'VRTC1' },
        pushSubscription: jest.fn(),
    },
}));

class PurchaseBase {
    constructor() {
        this.store = {
            getState: () => ({ scope: 'BEFORE_PURCHASE', proposalsReady: true }),
            dispatch: jest.fn(),
            subscribe: jest.fn(() => () => {}),
        };
        this.tradeOptions = {
            amount: 1,
            currency: 'USD',
            symbol: 'R_100',
            contractTypes: ['RISE'],
            duration: 1,
            duration_unit: 't',
        };
        this.data = { proposals: [], contract: {} };
        this.super_open_contracts = new Map();
        this.super_purchase_confirmed = false;
        this.options = {};
        this.purchase_in_flight = null;
        this.contractId = '';
        this.is_proposal_subscription_required = false;
        this.accountInfo = { loginid: 'VRTC1', currency: 'USD' };
        this.updateAndReturnTotalRuns = jest.fn(() => 1);
        this.renewProposalsOnPurchase = jest.fn();
        this.requestProposals = jest.fn();
        this.waitSuperReady = jest.fn(() => Promise.resolve());
    }
}

class PurchaseEngine extends Purchase(PurchaseBase) {}

class OpenContractBase {
    constructor() {
        this.super_open_contracts = new Map();
        this.super_settlements = [];
        this.data = { contract: {} };
        this.updateTotals = jest.fn();
        this.notifySuperWaiters = jest.fn();
        this.transaction_recovery_timeout = null;
    }
}

class OpenContractEngine extends OpenContract(OpenContractBase) {}

describe('SUPER concurrent trade engine', () => {
    beforeEach(() => {
        endExecutionSession();
        window.localStorage.clear();
        setExecutionMode('super');
        setMaxOpenContracts(2);
        beginExecutionSession();
        beginExecutionTiming();
        api_base.is_running = true;
        api_base.account_info = { currency: 'USD', loginid: 'VRTC1' };
        api_base.api.send.mockReset();
    });

    afterEach(() => {
        endExecutionSession();
    });

    it('counts an eligible signal and skips it when the concurrency limit is full', async () => {
        const engine = new PurchaseEngine();
        engine.super_open_contracts.set('1', { contract_id: 1 });
        engine.super_open_contracts.set('2', { contract_id: 2 });
        await engine.purchase('RISE');
        expect(api_base.api.send).not.toHaveBeenCalled();
        const stats = getExecutionStatsSnapshotForTests();
        expect(stats.eligible_signals).toBe(1);
        expect(stats.concurrency_skipped).toBe(1);
        expect(stats.purchases_requested).toBe(0);
    });

    it('confirms a new purchase while an earlier contract is still open', async () => {
        const engine = new PurchaseEngine();
        engine.super_open_contracts.set('100', { contract_id: 100 });
        markContractOpened('100');
        api_base.api.send.mockResolvedValue({
            buy: {
                contract_id: 101,
                transaction_id: 501,
                buy_price: 1,
                payout: 1.95,
                longcode: 'test',
            },
        });
        await engine.purchase('RISE');
        expect(engine.super_open_contracts.size).toBe(2);
        expect(engine.contractId).toBe('');
        expect(engine.super_purchase_confirmed).toBe(true);
        const stats = getExecutionStatsSnapshotForTests();
        expect(stats.purchases_confirmed).toBe(1);
        expect(stats.open_contracts).toBe(2);
        expect(stats.purchase_pending).toBe(false);
    });

    it('Stop blocks a SUPER purchase before any request is sent', async () => {
        const engine = new PurchaseEngine();
        api_base.is_running = false;
        await engine.purchase('RISE');
        expect(api_base.api.send).not.toHaveBeenCalled();
        expect(getExecutionStatsSnapshotForTests().purchases_requested).toBe(0);
    });

    it('requests a fresh proposal after PriceMoved and never reuses the old proposal ID', async () => {
        const engine = new PurchaseEngine();
        engine.is_proposal_subscription_required = true;
        engine.selectProposal = jest
            .fn()
            .mockReturnValueOnce({ id: 'expired-id', askPrice: 1 })
            .mockReturnValueOnce({ id: 'fresh-id', askPrice: 1 });
        api_base.api.send
            .mockRejectedValueOnce({ error: { code: 'PriceMoved', message: 'Price moved' } })
            .mockResolvedValueOnce({ buy: { contract_id: 301, transaction_id: 601, buy_price: 1 } });

        await engine.purchase('RISE');

        expect(api_base.api.send.mock.calls.map(call => call[0].buy)).toEqual(['expired-id', 'fresh-id']);
        expect(engine.requestProposals).toHaveBeenCalled();
        expect(engine.super_open_contracts.has('301')).toBe(true);
        expect(engine.super_purchase_confirmed).toBe(true);
    });

    it('settles only the contract ID that Deriv reports as sold', () => {
        const engine = new OpenContractEngine();
        engine.super_open_contracts.set('201', { contract_id: 201, settled: false });
        engine.super_open_contracts.set('202', { contract_id: 202, settled: false });
        markContractOpened('201');
        markContractOpened('202');
        const record_201 = engine.super_open_contracts.get('201');
        const contract = {
            contract_id: 201,
            is_sold: true,
            buy_price: 1,
            sell_price: 1.9,
            profit: 0.9,
            transaction_ids: { sell: 701 },
        };
        engine.handleSuperOpenContract(contract, record_201);
        expect(engine.super_open_contracts.has('201')).toBe(false);
        expect(engine.super_open_contracts.has('202')).toBe(true);
        expect(engine.updateTotals).toHaveBeenCalledWith(contract);
        expect(engine.super_settlements).toHaveLength(1);
        expect(engine.super_settlements[0].contract.contract_id).toBe(201);
        expect(engine.notifySuperWaiters).toHaveBeenCalled();
        expect(engine.data.contract).toBe(contract);
        const stats = getExecutionStatsSnapshotForTests();
        expect(stats.open_contracts).toBe(1);
        expect(stats.settlements).toBe(1);

        // A repeated settlement message must not add the contract twice.
        engine.handleSuperOpenContract(contract, record_201);
        expect(engine.super_settlements).toHaveLength(1);
        expect(getExecutionStatsSnapshotForTests().settlements).toBe(1);
    });
});

describe('SUPER scheduler events', () => {
    beforeEach(() => {
        endExecutionSession();
        window.localStorage.clear();
        setExecutionMode('super');
        setMaxOpenContracts(3);
        beginExecutionSession();
        api_base.is_running = true;
    });

    afterEach(() => {
        endExecutionSession();
    });

    const make_engine = () => {
        const engine = new TradeEngine({ observer: { emit: jest.fn() }, ticksService: {} });
        engine.super_accepting = true;
        return engine;
    };

    it('wakes on a settlement event without waiting for a new tick', async () => {
        const engine = make_engine();
        engine.store.dispatch({ type: 'NEW_TICK', payload: 11 });
        await expect(engine.watchSuper()).resolves.toBe('tick');

        let resolved = false;
        const waiting = engine.watchSuper().then(event => {
            resolved = true;
            return event;
        });
        await Promise.resolve();
        expect(resolved).toBe(false);
        engine.super_settlements.push({ contract: { contract_id: 77 } });
        engine.notifySuperWaiters();
        await expect(waiting).resolves.toBe('settlement');
        expect(engine.superHasSettlement()).toBe(true);
        expect(engine.superUseSettlement().contract.contract_id).toBe(77);
        expect(engine.data.contract.contract_id).toBe(77);
        expect(engine.superHasSettlement()).toBe(false);
    });

    it('releases queued ticks during a purchase instead of dropping them', async () => {
        const engine = make_engine();
        beginExecutionTiming();
        // The first unique tick of a session is the reference tick and is skipped.
        expect(processIncomingTick(20, 900).skipped).toBe(true);
        setPurchasePending(true);
        expect(processIncomingTick(21, 1000).queued).toBe(true);
        expect(processIncomingTick(22, 1100).queued).toBe(true);
        setPurchasePending(false);
        await expect(engine.watchSuper()).resolves.toBe('tick');
        await expect(engine.watchSuper()).resolves.toBe('tick');
        expect(getExecutionStatsSnapshotForTests().queued_released).toBe(2);
    });

    it('wakes immediately with stop when the session ends', async () => {
        const engine = make_engine();
        const waiting = engine.watchSuper();
        endExecutionSession();
        await expect(waiting).resolves.toBe('stop');
    });
});
