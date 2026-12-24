import {
    beginKforceExclusive,
    endKforceExclusive,
    resetKforceBridgeForTests,
    subscribeKforceSignals,
} from '@/kforce/kforce-bridge';
import { api_base } from '@/external/bot-skeleton/services/api/api-base';
import Purchase from '@/external/bot-skeleton/services/tradeEngine/trade/Purchase';

jest.mock('@/external/bot-skeleton/services/api/api-base', () => ({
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
        this.new_tick = 1700000500;
        this.store = {
            getState: () => ({ scope: 'BEFORE_PURCHASE', proposalsReady: true, newTick: this.new_tick }),
            dispatch: jest.fn(),
            subscribe: jest.fn(() => () => {}),
        };
        this.tradeOptions = {
            amount: 1,
            currency: 'USD',
            symbol: 'R_100',
            contractTypes: ['DIGITEVEN', 'DIGITODD'],
            duration: 5,
            duration_unit: 't',
            prediction: 3,
        };
        this.data = { proposals: [], contract: {} };
        this.options = { symbol: 'R_100' };
        this.purchase_in_flight = null;
        this.contractId = '';
        this.is_proposal_subscription_required = false;
        this.accountInfo = { loginid: 'VRTC1', currency: 'USD' };
        this.updateAndReturnTotalRuns = jest.fn(() => 1);
        this.renewProposalsOnPurchase = jest.fn();
        this.requestProposals = jest.fn();
        this.getPipSize = () => 2;
        this.observer = { emit: jest.fn() };
    }
}

class PurchaseEngine extends Purchase(PurchaseBase) {}

describe('Bot Builder purchase path under K-FORCE exclusive control', () => {
    beforeEach(() => {
        resetKforceBridgeForTests();
        api_base.is_running = true;
        api_base.api.send.mockReset();
    });

    afterEach(() => {
        endKforceExclusive();
        resetKforceBridgeForTests();
    });

    it('sends the signal to K-FORCE and never sends its own buy', async () => {
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        const engine = new PurchaseEngine();

        await engine.purchase('DIGITEVEN');

        expect(api_base.api.send).not.toHaveBeenCalled();
        expect(engine.purchase_in_flight).toBeNull();
        expect(engine.renewProposalsOnPurchase).not.toHaveBeenCalled();
        expect(listener).toHaveBeenCalledTimes(1);
        const signal = listener.mock.calls[0][0];
        expect(signal.contract_type).toBe('DIGITEVEN');
        expect(signal.tick_epoch).toBe(1700000500);
        expect(signal.stake).toBe(1);
        expect(signal.duration).toBe(5);
        expect(signal.prediction).toBe(3);
        expect(signal.pip_decimals).toBe(2);
        expect(signal.symbol).toBe('R_100');

        // The same tick and contract must not produce a second signal.
        engine.new_tick = 1700000500;
        await engine.purchase('DIGITEVEN');
        expect(listener).toHaveBeenCalledTimes(1);
        expect(api_base.api.send).not.toHaveBeenCalled();
    });

    it('restores the normal Bot Builder purchase path after K-FORCE releases control', async () => {
        api_base.api.send.mockResolvedValue({
            buy: { contract_id: 777, transaction_id: 1, buy_price: 1, payout: 1.95, longcode: 'test' },
        });
        const listener = jest.fn();
        subscribeKforceSignals(listener);
        beginKforceExclusive();
        endKforceExclusive();
        const engine = new PurchaseEngine();

        await engine.purchase('DIGITEVEN');

        expect(listener).not.toHaveBeenCalled();
        expect(api_base.api.send).toHaveBeenCalledTimes(1);
        expect(api_base.api.send.mock.calls[0][0]).toMatchObject({
            buy: '1',
            price: 1,
            parameters: expect.objectContaining({ contract_type: 'DIGITEVEN', symbol: 'R_100', amount: 1 }),
        });
    });
});
