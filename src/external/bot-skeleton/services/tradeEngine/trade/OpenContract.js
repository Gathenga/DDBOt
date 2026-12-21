import { getRoundedNumber } from '@/components/shared';
import { markContractSettled } from '@/utils/execution-mode';
import { api_base } from '../../api/api-base';
import { contract as broadcastContract, contractStatus } from '../utils/broadcast';
import { openContractReceived, sell } from './state/actions';

export default Engine =>
    class OpenContract extends Engine {
        observeOpenContract() {
            if (!api_base.api) return;
            const subscription = api_base.api.onMessage().subscribe(({ data }) => {
                if (data.msg_type === 'proposal_open_contract') {
                    const contract = data.proposal_open_contract;
                    if (!contract) return;

                    // SUPER tracks each confirmed contract separately and lets
                    // several of them be open at the same time.
                    const super_record = this.super_open_contracts.get(String(contract.contract_id));
                    if (super_record) {
                        this.handleSuperOpenContract(contract, super_record);
                        return;
                    }

                    if (!this.expectedContractId(contract?.contract_id)) {
                        return;
                    }

                    this.setContractFlags(contract);

                    this.data.contract = contract;

                    broadcastContract({ accountID: api_base.account_info.loginid, ...contract });

                    if (this.isSold) {
                        markContractSettled(contract.contract_id, Date.now());
                        this.contractId = '';
                        clearTimeout(this.transaction_recovery_timeout);
                        this.updateTotals(contract);
                        contractStatus({
                            id: 'contract.sold',
                            data: contract.transaction_ids.sell,
                            contract,
                        });

                        if (this.afterPromise) {
                            this.afterPromise();
                        }

                        this.store.dispatch(sell());
                    } else {
                        this.store.dispatch(openContractReceived());
                    }
                }
            });
            api_base.pushSubscription(subscription);
        }

        handleSuperOpenContract(contract, record) {
            if (record.settled) return;
            record.contract = contract;
            broadcastContract({ accountID: api_base.account_info?.loginid, ...contract });

            if (!contract.is_sold) {
                return;
            }

            record.settled = true;
            this.super_open_contracts.delete(String(contract.contract_id));
            this.data.contract = contract;
            clearTimeout(this.transaction_recovery_timeout);
            this.updateTotals(contract);
            contractStatus({
                id: 'contract.sold',
                data: contract.transaction_ids?.sell,
                contract,
            });
            const settled_at = Date.now();
            markContractSettled(contract.contract_id, settled_at);
            this.super_settlements.push({ contract, settled_at });
            this.notifySuperWaiters();
        }

        waitForAfter() {
            return new Promise(resolve => {
                this.afterPromise = resolve;
            });
        }

        setContractFlags(contract) {
            const { is_expired, is_valid_to_sell, is_sold, entry_tick } = contract;

            this.isSold = Boolean(is_sold);
            this.isSellAvailable = !this.isSold && Boolean(is_valid_to_sell);
            this.isExpired = Boolean(is_expired);
            this.hasEntryTick = Boolean(entry_tick);
        }

        expectedContractId(contractId) {
            return this.contractId && contractId === this.contractId;
        }

        getSellPrice() {
            const { bid_price: bidPrice, buy_price: buyPrice, currency } = this.data.contract;
            return getRoundedNumber(Number(bidPrice) - Number(buyPrice), currency);
        }
    };
