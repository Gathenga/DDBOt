import { interceptKforceFromEngine, isKforceExclusive } from '@/kforce/kforce-bridge';
import {
    getExecutionMode,
    getMaxOpenContracts,
    getRetryDelayMs,
    isExecutionSessionActive,
    markContractOpened,
    markEligibleSignal,
    markExecutionStage,
    markSignalGenerated,
    recordConcurrencySkip,
    recordPurchaseFailed,
    setPurchasePending,
} from '@/utils/execution-mode';
import { LogTypes } from '../../../constants/messages';
import { api_base } from '../../api/api-base';
import { contractStatus, info, log } from '../utils/broadcast';
import { doUntilDone, getUUID, recoverFromError, tradeOptionToBuy } from '../utils/helpers';
import { clearProposals, purchaseSuccessful } from './state/actions';
import { BEFORE_PURCHASE } from './state/constants';

let delayIndex = 0;
let purchase_reference;

export default Engine =>
    class Purchase extends Engine {
        purchase(contract_type) {
            // Stop blocks every new purchase, including one that a tick signal
            // triggered just before the Stop button was pressed.
            if (api_base.is_running === false) {
                return Promise.resolve();
            }
            // K-FORCE exclusive control. The Bot Builder still evaluates its
            // strategy and reaches this purchase block, but it does not send
            // its own buy. The live signal goes to K-FORCE, which executes it
            // through its own fast path. This returns at once so the strategy
            // keeps evaluating the next ticks.
            if (isKforceExclusive()) {
                interceptKforceFromEngine(this, contract_type);
                return Promise.resolve();
            }
            // SUPER uses its own contract map and does not enter the sequential
            // DURING_PURCHASE scope. SLOW and FAST keep the original lifecycle.
            if (getExecutionMode() === 'super') {
                return this.purchaseConcurrent(contract_type);
            }
            // Prevent calling purchase twice
            if (this.store.getState().scope !== BEFORE_PURCHASE) {
                return Promise.resolve();
            }
            // A rapid repeated callback must not send a second buy for the same
            // cycle. The lock is released when the buy succeeds or fails.
            if (this.purchase_in_flight) {
                return this.purchase_in_flight;
            }

            // Stop before purchase if the stake currency does not match the
            // active Deriv account. This prevents a KES stake going to a USD
            // account or the other way round.
            const active_currency = String(api_base.account_info?.currency || '').toUpperCase();
            const stake_currency = String(
                (this.is_proposal_subscription_required ? this.trade_option?.currency : this.tradeOptions?.currency) ||
                    ''
            ).toUpperCase();
            if (active_currency && stake_currency && stake_currency !== active_currency) {
                throw new Error(
                    `The stake is in ${stake_currency}, but the active Deriv account uses ${active_currency}. Stop the bot and switch the trading currency back.`
                );
            }

            markSignalGenerated();
            markEligibleSignal();

            const onSuccess = response => {
                this.purchase_in_flight = null;
                markExecutionStage('purchase_confirmed', { contract_id: response?.buy?.contract_id });
                markContractOpened(response.buy.contract_id);
                // Don't unnecessarily send a forget request for a purchased contract.
                const { buy } = response;

                contractStatus({
                    id: 'contract.purchase_received',
                    data: buy.transaction_id,
                    buy,
                });

                this.contractId = buy.contract_id;

                // Let the trading journal record this real purchase. The journal
                // only reads the contract, it never sends a trade.
                if (typeof window !== 'undefined' && window.dispatchEvent) {
                    window.dispatchEvent(
                        new CustomEvent('davies:trade-purchased', {
                            detail: { contract_id: buy.contract_id },
                        })
                    );
                }

                this.store.dispatch(purchaseSuccessful());

                if (this.is_proposal_subscription_required) {
                    this.renewProposalsOnPurchase();
                }

                delayIndex = 0;
                log(LogTypes.PURCHASE, { longcode: buy.longcode, transaction_id: buy.transaction_id });
                info({
                    accountID: this.accountInfo.loginid,
                    totalRuns: this.updateAndReturnTotalRuns(),
                    transaction_ids: { buy: buy.transaction_id },
                    contract_type,
                    buy_price: buy.buy_price,
                });
            };

            if (this.is_proposal_subscription_required) {
                const { id, askPrice } = this.selectProposal(contract_type);

                const action = () => api_base.api.send({ buy: id, price: askPrice });

                this.isSold = false;
                markExecutionStage('purchase_requested');
                setPurchasePending(true);

                contractStatus({
                    id: 'contract.purchase_sent',
                    data: askPrice,
                });

                if (!this.options.timeMachineEnabled) {
                    this.purchase_in_flight = doUntilDone(action)
                        .then(onSuccess)
                        .finally(() => {
                            this.purchase_in_flight = null;
                            setPurchasePending(false);
                        });
                    return this.purchase_in_flight;
                }

                this.purchase_in_flight = recoverFromError(
                    action,
                    (errorCode, makeDelay) => {
                        // if disconnected no need to re-subscription (handled by live-api)
                        if (errorCode !== 'DisconnectError') {
                            this.renewProposalsOnPurchase();
                        } else {
                            this.clearProposals();
                        }

                        const unsubscribe = this.store.subscribe(() => {
                            const { scope, proposalsReady } = this.store.getState();
                            if (scope === BEFORE_PURCHASE && proposalsReady) {
                                makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                                unsubscribe();
                            }
                        });
                    },
                    ['PriceMoved', 'InvalidContractProposal'],
                    delayIndex++
                )
                    .then(onSuccess)
                    .finally(() => {
                        this.purchase_in_flight = null;
                        setPurchasePending(false);
                    });
                return this.purchase_in_flight;
            }
            const trade_option = tradeOptionToBuy(contract_type, this.tradeOptions);
            const action = () => api_base.api.send(trade_option);

            this.isSold = false;
            markExecutionStage('purchase_requested');
            setPurchasePending(true);

            contractStatus({
                id: 'contract.purchase_sent',
                data: this.tradeOptions.amount,
            });

            if (!this.options.timeMachineEnabled) {
                this.purchase_in_flight = doUntilDone(action)
                    .then(onSuccess)
                    .finally(() => {
                        this.purchase_in_flight = null;
                        setPurchasePending(false);
                    });
                return this.purchase_in_flight;
            }

            this.purchase_in_flight = recoverFromError(
                action,
                (errorCode, makeDelay) => {
                    if (errorCode === 'DisconnectError') {
                        this.clearProposals();
                    }
                    const unsubscribe = this.store.subscribe(() => {
                        const { scope } = this.store.getState();
                        if (scope === BEFORE_PURCHASE) {
                            makeDelay().then(() => this.observer.emit('REVERT', 'before'));
                            unsubscribe();
                        }
                    });
                },
                ['PriceMoved', 'InvalidContractProposal'],
                delayIndex++
            )
                .then(onSuccess)
                .finally(() => {
                    this.purchase_in_flight = null;
                    setPurchasePending(false);
                });
            return this.purchase_in_flight;
        }
        /**
         * SUPER purchase path. One interpreter purchase is in flight at a time,
         * but an earlier confirmed contract can stay open while the next signal
         * is evaluated and bought. Contracts are tracked independently by ID.
         */
        purchaseConcurrent(contract_type) {
            if (api_base.is_running === false || !isExecutionSessionActive()) {
                return Promise.resolve();
            }
            if (this.purchase_in_flight) {
                return this.purchase_in_flight;
            }
            const active_currency = String(api_base.account_info?.currency || '').toUpperCase();
            const stake_currency = String(
                (this.is_proposal_subscription_required ? this.trade_option?.currency : this.tradeOptions?.currency) ||
                    ''
            ).toUpperCase();
            if (active_currency && stake_currency && stake_currency !== active_currency) {
                throw new Error(
                    `The stake is in ${stake_currency}, but the active Deriv account uses ${active_currency}. Stop the bot and switch the trading currency back.`
                );
            }
            markSignalGenerated();
            markEligibleSignal();
            if (this.super_open_contracts.size >= getMaxOpenContracts()) {
                // The signal was eligible, but the configured concurrency limit
                // is full. Count it instead of silently losing it.
                recordConcurrencySkip();
                return Promise.resolve();
            }

            this.isSold = false;
            setPurchasePending(true);
            contractStatus({
                id: 'contract.purchase_sent',
                data: this.is_proposal_subscription_required
                    ? this.data.proposals[0]?.ask_price
                    : this.tradeOptions.amount,
            });

            const run = this.sendSuperBuy(contract_type)
                .then(response => {
                    if (!response) return null;
                    this.handleSuperPurchaseSuccess(response, contract_type);
                    return response;
                })
                .catch(error => {
                    recordPurchaseFailed();
                    throw error;
                })
                .finally(() => {
                    this.purchase_in_flight = null;
                    setPurchasePending(false);
                });
            this.purchase_in_flight = run;
            return run;
        }

        async sendSuperBuy(contract_type) {
            const proposal_required = Boolean(this.is_proposal_subscription_required);
            let attempts = 0;
            const retryable = [
                'PriceMoved',
                'InvalidContractProposal',
                'ContractBuyValidationError',
                'RateLimit',
                'DisconnectError',
                'MarketIsClosed',
                'OpenPositionLimitExceeded',
                'WrongResponse',
                'CallError',
            ];
            while (api_base.is_running !== false && isExecutionSessionActive()) {
                let request;
                if (proposal_required) {
                    let selected;
                    try {
                        selected = this.selectProposal(contract_type);
                    } catch (error) {
                        attempts += 1;
                        if (attempts > 4 || api_base.is_running === false) throw error;
                        this.data.proposals = [];
                        this.store.dispatch(clearProposals());
                        this.requestProposals();
                        await this.waitSuperReady();
                        await new Promise(resolve => setTimeout(resolve, getRetryDelayMs(attempts)));
                        continue;
                    }
                    request = { buy: selected.id, price: selected.askPrice };
                } else {
                    request = tradeOptionToBuy(contract_type, this.tradeOptions);
                }
                try {
                    markExecutionStage('purchase_requested');
                    return await api_base.api.send(request);
                } catch (error) {
                    const code = error?.error?.code || error?.code;
                    if (!retryable.includes(code)) throw error;
                    attempts += 1;
                    if (attempts > (proposal_required ? 4 : 6)) throw error;
                    // Never reuse a rejected or expired proposal ID. Request a
                    // fresh proposal before the next attempt.
                    if (
                        proposal_required &&
                        ['PriceMoved', 'InvalidContractProposal', 'ContractBuyValidationError'].includes(code)
                    ) {
                        this.data.proposals = [];
                        this.store.dispatch(clearProposals());
                        this.requestProposals();
                        if (api_base.is_running !== false) await this.waitSuperReady();
                    }
                    await new Promise(resolve => setTimeout(resolve, getRetryDelayMs(attempts)));
                }
            }
            return null;
        }

        handleSuperPurchaseSuccess(response, contract_type) {
            const { buy } = response;
            const now_at = Date.now();
            this.super_open_contracts.set(String(buy.contract_id), {
                contract_id: buy.contract_id,
                opened_at: now_at,
                buy,
                contract: { ...buy, contract_id: buy.contract_id, status: 'open' },
            });
            markExecutionStage('purchase_confirmed', { contract_id: buy.contract_id });
            markContractOpened(buy.contract_id);
            this.super_purchase_confirmed = true;

            contractStatus({
                id: 'contract.purchase_received',
                data: buy.transaction_id,
                buy,
            });

            if (typeof window !== 'undefined' && window.dispatchEvent) {
                window.dispatchEvent(
                    new CustomEvent('davies:trade-purchased', {
                        detail: { contract_id: buy.contract_id },
                    })
                );
            }

            if (this.is_proposal_subscription_required) {
                this.renewProposalsOnPurchase();
            }
            delayIndex = 0;
            log(LogTypes.PURCHASE, { longcode: buy.longcode, transaction_id: buy.transaction_id });
            info({
                accountID: this.accountInfo.loginid,
                totalRuns: this.updateAndReturnTotalRuns(),
                transaction_ids: { buy: buy.transaction_id },
                contract_type,
                buy_price: buy.buy_price,
            });
        }

        getPurchaseReference = () => purchase_reference;
        regeneratePurchaseReference = () => {
            purchase_reference = getUUID();
        };
    };
