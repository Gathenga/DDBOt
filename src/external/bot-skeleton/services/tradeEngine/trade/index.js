import { applyMiddleware, createStore } from 'redux';
import { thunk } from 'redux-thunk';
import {
    beginExecutionTiming,
    getExecutionMode,
    getQueuedSignalCount,
    isExecutionSessionActive,
    isPurchasePending,
    markExecutionTickProcessed,
    subscribeExecutionTiming,
    takeQueuedSignal,
} from '@/utils/execution-mode';
import { localize } from '@deriv-com/translations';
import { createError } from '../../../utils/error';
import { observer as globalObserver } from '../../../utils/observer';
import { api_base } from '../../api/api-base';
import { checkBlocksForProposalRequest, doUntilDone } from '../utils/helpers';
import { expectInitArg } from '../utils/sanitize';
import { proposalsReady, start } from './state/actions';
import * as constants from './state/constants';
import rootReducer from './state/reducers';
import Balance from './Balance';
import OpenContract from './OpenContract';
import Proposal from './Proposal';
import Purchase from './Purchase';
import Sell from './Sell';
import Ticks from './Ticks';
import Total from './Total';

const watchBefore = store =>
    watchScope({
        store,
        stopScope: constants.DURING_PURCHASE,
        passScope: constants.BEFORE_PURCHASE,
        passFlag: 'proposalsReady',
    });

const watchDuring = store =>
    watchScope({
        store,
        stopScope: constants.STOP,
        passScope: constants.DURING_PURCHASE,
        passFlag: 'openContract',
    });

/* The watchScope function is called randomly and resets the prevTick
 * which leads to the same problem we try to solve. So prevTick is isolated
 */
let prevTick;
const watchScope = ({ store, stopScope, passScope, passFlag }) => {
    // in case watch is called after stop is fired
    if (store.getState().scope === stopScope) {
        return Promise.resolve(false);
    }

    // SUPER keeps eligible ticks that arrived during an outstanding purchase in
    // a controlled queue. Release them one at a time when the strategy is ready
    // to evaluate the next signal, so no eligible signal is silently lost.
    let queued_pending = null;
    if (passScope === constants.BEFORE_PURCHASE) {
        const current_state = store.getState();
        const queued_signal = takeQueuedSignal();
        if (queued_signal) {
            if (current_state.scope === passScope && current_state[passFlag]) {
                markExecutionTickProcessed(queued_signal.epoch, Date.now(), queued_signal.received_at, {
                    tick_id: queued_signal.tick_id,
                    server_epoch: queued_signal.epoch,
                    received_perf: queued_signal.received_perf,
                });
                return Promise.resolve(true);
            }
            // The queued tick arrived earlier, so the store's newTick value does
            // not change. Resolve when proposals become ready even without a
            // newer tick event.
            queued_pending = queued_signal;
        }
    }

    return new Promise(resolve => {
        const unsubscribe = store.subscribe(() => {
            const newState = store.getState();

            if (queued_pending) {
                if (newState.scope === passScope && newState[passFlag]) {
                    markExecutionTickProcessed(queued_pending.epoch, Date.now(), queued_pending.received_at, {
                        tick_id: queued_pending.tick_id,
                        server_epoch: queued_pending.epoch,
                        received_perf: queued_pending.received_perf,
                    });
                    unsubscribe();
                    resolve(true);
                } else if (newState.scope === stopScope) {
                    unsubscribe();
                    resolve(false);
                }
                return;
            }

            if (newState.newTick === prevTick) return;
            prevTick = newState.newTick;

            if (newState.scope === passScope && newState[passFlag]) {
                if (passScope === constants.BEFORE_PURCHASE) {
                    markExecutionTickProcessed(newState.newTick, Date.now());
                }
                unsubscribe();
                resolve(true);
            }

            if (newState.scope === stopScope) {
                unsubscribe();
                resolve(false);
            }
        });
    });
};

export default class TradeEngine extends Balance(Purchase(Sell(OpenContract(Proposal(Ticks(Total(class {}))))))) {
    constructor($scope) {
        super();
        this.observer = $scope.observer;
        this.$scope = $scope;
        this.observe();
        this.data = {
            contract: {},
            proposals: [],
        };
        this.subscription_id_for_accumulators = null;
        this.is_proposal_requested_for_accumulators = false;
        this.store = createStore(rootReducer, applyMiddleware(thunk));
        // SUPER mode tracks each contract by its own Deriv contract ID. The
        // sequential SLOW/FAST path keeps using contractId/isSold as before.
        this.super_open_contracts = new Map();
        this.super_settlements = [];
        this.super_waiters = new Set();
        this.super_accepting = false;
        this.super_purchase_confirmed = false;
        this.prev_super_tick = undefined;
    }

    init(...args) {
        const [token, options] = expectInitArg(args);
        const { symbol } = options;

        this.initArgs = args;
        this.options = options;
        this.startPromise = this.loginAndGetBalance(token);

        if (!this.checkTicksPromiseExists()) this.watchTicks(symbol);
    }

    start(tradeOptions) {
        if (!this.options) {
            throw createError('NotInitialized', localize('Bot.init is not called'));
        }

        globalObserver.emit('bot.running');
        // Start one timing record for this signal-to-purchase cycle.
        beginExecutionTiming();

        const validated_trade_options = this.validateTradeOptions(tradeOptions);

        this.tradeOptions = { ...validated_trade_options, symbol: this.options.symbol };
        if (getExecutionMode() === 'super') {
            this.super_accepting = true;
            this.super_purchase_confirmed = false;
        }
        this.store.dispatch(start());
        this.checkLimits(validated_trade_options);

        this.makeDirectPurchaseDecision();
    }

    loginAndGetBalance(token) {
        if (this.token === token) {
            return Promise.resolve();
        }
        // for strategies using total runs, GetTotalRuns function is trying to get loginid and it gets called before Proposals calls.
        // the below required loginid to be set in Proposal calls where loginAndGetBalance gets resolved.
        // Earlier this used to happen as soon as we get ticks_history response and by the time GetTotalRuns gets called we have required info.
        this.accountInfo = api_base.account_info;
        this.token = api_base.token;
        return new Promise(resolve => {
            // Try to recover from a situation where API doesn't give us a correct response on
            // "proposal_open_contract" which would make the bot run forever. When there's a "sell"
            // event, wait a couple seconds for the API to give us the correct "proposal_open_contract"
            // response, if there's none after x seconds. Send an explicit request, which _should_
            // solve the issue. This is a backup!
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'transaction' && data.transaction.action === 'sell') {
                    this.transaction_recovery_timeout = setTimeout(() => {
                        const { contract } = this.data;
                        const is_same_contract = contract.contract_id === data.transaction.contract_id;
                        const is_open_contract = contract.status === 'open';
                        if (is_same_contract && is_open_contract) {
                            doUntilDone(() => {
                                api_base.api.send({ proposal_open_contract: 1, contract_id: contract.contract_id });
                            }, ['PriceMoved']);
                        }
                    }, 1500);
                }
                resolve();
            });
            api_base.pushSubscription(subscription);
        });
    }

    observe() {
        this.observeOpenContract();
        this.observeBalance();
        this.observeProposals();
    }

    watch(watchName) {
        if (watchName === 'super') {
            return this.watchSuper();
        }
        if (watchName === 'before') {
            return watchBefore(this.store);
        }
        return watchDuring(this.store);
    }

    notifySuperWaiters() {
        this.super_waiters.forEach(listener => listener());
    }

    superHasSettlement() {
        return this.super_settlements.length > 0;
    }

    superUseSettlement() {
        const item = this.super_settlements.shift();
        if (item) {
            this.data.contract = item.contract;
        }
        return item || null;
    }

    superConsumePurchase() {
        const confirmed = this.super_purchase_confirmed;
        this.super_purchase_confirmed = false;
        return confirmed;
    }

    superHasOpenContracts() {
        return this.super_open_contracts.size > 0;
    }

    hasOpenContractsForStop() {
        if (this.purchase_in_flight) return true;
        if (this.super_open_contracts.size > 0) return true;
        return Boolean(this.contractId && this.isSold === false);
    }

    superIsActive() {
        return api_base.is_running !== false && isExecutionSessionActive() && this.super_accepting;
    }

    stopSuperSignals() {
        this.super_accepting = false;
        this.notifySuperWaiters();
    }

    /**
     * SUPER tick/settlement scheduler. It waits for one event only:
     * a unique evaluated tick, a queued tick released after a purchase, or a
     * real settled contract. It never waits for a whole contract before the
     * next eligible tick can be evaluated.
     */
    watchSuper() {
        return new Promise(resolve => {
            let done = false;
            let busy = false;
            let unsubscribe_store = () => {};
            let unsubscribe_execution = () => {};
            let notify = () => {};
            const finish = event => {
                if (done) return;
                done = true;
                unsubscribe_store();
                unsubscribe_execution();
                this.super_waiters.delete(notify);
                resolve(event);
            };
            const check = () => {
                if (done || busy) return;
                busy = true;
                try {
                    if (api_base.is_running === false || !isExecutionSessionActive()) {
                        finish('stop');
                        return;
                    }
                    if (this.super_settlements.length > 0) {
                        finish('settlement');
                        return;
                    }
                    if (!this.super_accepting) return;
                    if (getQueuedSignalCount() > 0 && !isPurchasePending()) {
                        const signal = takeQueuedSignal();
                        if (signal) {
                            markExecutionTickProcessed(signal.epoch, Date.now(), signal.received_at, {
                                tick_id: signal.tick_id,
                                server_epoch: signal.epoch,
                                received_perf: signal.received_perf,
                            });
                            finish('tick');
                            return;
                        }
                    }
                    const state = this.store.getState();
                    if (state.newTick !== undefined && state.newTick !== this.prev_super_tick) {
                        this.prev_super_tick = state.newTick;
                        markExecutionTickProcessed(Number(state.newTick), Date.now());
                        finish('tick');
                    }
                } finally {
                    busy = false;
                }
            };
            notify = check;
            this.super_waiters.add(notify);
            unsubscribe_store = this.store.subscribe(check);
            unsubscribe_execution = subscribeExecutionTiming(check);
            check();
        });
    }

    /** Resolve when fresh proposals are ready, or immediately for direct buy. */
    waitSuperReady() {
        return new Promise(resolve => {
            let done = false;
            let unsubscribe_store = () => {};
            let unsubscribe_execution = () => {};
            const finish = () => {
                if (done) return;
                done = true;
                unsubscribe_store();
                unsubscribe_execution();
                resolve();
            };
            const check = () => {
                if (api_base.is_running === false || !isExecutionSessionActive()) {
                    finish();
                    return;
                }
                if (this.store.getState().proposalsReady) finish();
            };
            unsubscribe_store = this.store.subscribe(check);
            unsubscribe_execution = subscribeExecutionTiming(check);
            check();
        });
    }

    makeDirectPurchaseDecision() {
        const { has_payout_block, is_basis_payout } = checkBlocksForProposalRequest();
        this.is_proposal_subscription_required = has_payout_block || is_basis_payout;

        if (this.is_proposal_subscription_required) {
            this.makeProposals({ ...this.options, ...this.tradeOptions });
            this.checkProposalReady();
        } else {
            this.store.dispatch(proposalsReady());
        }
    }
}
