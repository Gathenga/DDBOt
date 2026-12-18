import { action, computed, makeObservable, observable, reaction } from 'mobx';
import { formatDate } from '@/components/shared';
import { LogTypes } from '@/external/bot-skeleton';
import { ProposalOpenContract } from '@deriv/api-types';
import { TPortfolioPosition, TStores } from '@deriv/stores/types';
import { TContractInfo } from '../components/summary/summary-card.types';
import { transaction_elements } from '../constants/transactions';
import { getStoredItemsByKey, getStoredItemsByUser, setStoredItemsByKey } from '../utils/session-storage';
import RootStore from './root-store';

type TTransaction = {
    type: string;
    data?: string | TContractInfo;
};

type TElement = {
    [key: string]: TTransaction[];
};

export type TTransactionStatistics = {
    lost_contracts: number;
    won_contracts: number;
    number_of_runs: number;
    total_profit: number;
    total_payout: number;
    total_stake: number;
    open_contracts: number;
    open_stake: number;
    realised_profit: number;
};

const roundTo = (value: number, digits = 8) => {
    if (!Number.isFinite(value)) return 0;
    const factor = 10 ** digits;
    return Math.round((value + Number.EPSILON) * factor) / factor;
};

/** Deriv sends money values as text ("1.00", "0.90"). Always convert them to numbers. */
export const toNumber = (value: unknown): number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    const number = typeof value === 'number' ? value : Number(value);
    return Number.isFinite(number) ? number : undefined;
};

// formatDate / toMoment expect epoch in seconds (or a date string).
// Deriv sends seconds. Convert milliseconds to seconds if a provider sends them.
const toTimeInput = (value: unknown): string | number | undefined => {
    if (value === null || value === undefined || value === '') return undefined;
    let numeric: number | undefined;
    if (typeof value === 'number') numeric = value;
    else if (typeof value === 'string' && /^\d+(\.\d+)?$/.test(value.trim())) numeric = Number(value);
    if (numeric !== undefined) {
        if (!Number.isFinite(numeric)) return undefined;
        return numeric > 1e12 ? numeric / 1000 : numeric;
    }
    return String(value);
};

const formatTimeValue = (value: unknown): string | undefined => {
    const input = toTimeInput(value);
    if (input === undefined) return undefined;
    try {
        const formatted = formatDate(input as never, 'YYYY-M-D HH:mm:ss [GMT]');
        return formatted && formatted !== 'Invalid date' && !/^(NaN|Invalid)/i.test(formatted) ? formatted : undefined;
    } catch {
        return undefined;
    }
};

const firstValue = (...values: unknown[]): string | number | undefined => {
    for (const value of values) {
        if (value === null || value === undefined || value === '') continue;
        if (typeof value === 'number') return Number.isFinite(value) ? value : String(value);
        return String(value);
    }
    return undefined;
};

/**
 * A contract is settled only when Deriv says it is sold or its status is
 * won/lost. Open contracts can already carry is_expired or a live exit spot,
 * so those fields alone must not mark a contract as settled.
 */
export const isContractSettled = (contract: Partial<TContractInfo> | null | undefined): boolean => {
    if (!contract) return false;
    const status = typeof contract.status === 'string' ? contract.status.toLowerCase() : '';
    const sold = contract.is_sold === true || Number(contract.is_sold) === 1;
    return sold || ['won', 'lost', 'sold'].includes(status);
};

const mergeDefined = (
    previous: Partial<TContractInfo> | undefined,
    incoming: Partial<TContractInfo>
): Partial<TContractInfo> => {
    const merged: Record<string, unknown> = { ...(previous ?? {}) };
    Object.entries(incoming as Record<string, unknown>).forEach(([key, value]) => {
        if (value !== undefined) merged[key] = value;
    });
    if (previous?.transaction_ids || incoming?.transaction_ids) {
        merged.transaction_ids = { ...(previous?.transaction_ids ?? {}), ...(incoming?.transaction_ids ?? {}) };
    }
    return merged as Partial<TContractInfo>;
};

/**
 * Build one complete contract record from a partial Deriv contract message and
 * any earlier record of the same contract. All money fields become numbers, and
 * both tick and spot fields are read because Deriv uses different names for
 * different contract types.
 */
export const normaliseContract = (
    incoming: Partial<TContractInfo>,
    previous?: Partial<TContractInfo>
): TContractInfo => {
    const merged = mergeDefined(previous, incoming) as Record<string, unknown>;
    const settled = isContractSettled(merged as Partial<TContractInfo>);
    const buy_price = toNumber(merged.buy_price);
    const sell_price = toNumber(merged.sell_price);
    const payout = toNumber(merged.payout);
    let profit = toNumber(merged.profit);
    if (!settled) {
        profit = 0;
    } else if (profit === undefined && sell_price !== undefined && buy_price !== undefined) {
        profit = roundTo(sell_price - buy_price, 8);
    }

    const entry_tick = firstValue(
        merged.entry_tick_display_value,
        merged.entry_tick,
        merged.entry_spot_display_value,
        merged.entry_spot
    );
    // Show the exit spot and settlement time only after settlement. Deriv can
    // send a provisional exit spot while the contract still shows is_sold: 0.
    const exit_tick = settled
        ? firstValue(merged.exit_tick_display_value, merged.exit_tick, merged.exit_spot_display_value, merged.exit_spot)
        : undefined;
    const entry_time = formatTimeValue(
        merged.entry_tick_time ?? merged.entry_spot_time ?? merged.purchase_time ?? merged.date_start
    );
    const exit_time = settled
        ? formatTimeValue(merged.exit_tick_time ?? merged.exit_spot_time ?? merged.sell_time)
        : undefined;
    const purchase_time_display = formatTimeValue(merged.purchase_time ?? merged.date_start);
    const settlement_time_display = settled
        ? formatTimeValue(merged.sell_time ?? merged.exit_spot_time ?? merged.date_settlement)
        : undefined;
    const verdict = typeof merged.status === 'string' ? merged.status.toLowerCase() : '';

    return {
        ...(merged as unknown as TContractInfo),
        contract_id: merged.contract_id !== undefined ? toNumber(merged.contract_id) ?? merged.contract_id : undefined,
        status: (typeof merged.status === 'string' ? merged.status : previous?.status) as TContractInfo['status'],
        buy_price: buy_price ?? 0,
        sell_price: sell_price ?? 0,
        payout: payout ?? 0,
        profit: settled ? profit ?? 0 : 0,
        is_completed: settled,
        is_sold: settled ? 1 : 0,
        entry_tick: entry_tick as TContractInfo['entry_tick'],
        exit_tick: exit_tick as TContractInfo['exit_tick'],
        entry_tick_time: entry_time,
        exit_tick_time: exit_time,
        purchase_time_display,
        settlement_time_display,
        purchase_time: purchase_time_display ?? merged.purchase_time,
        date_start: formatTimeValue(merged.date_start) ?? previous?.date_start,
        verdict: verdict || undefined,
    } as TContractInfo;
};

/** One accounting calculation for the whole session. Each contract is counted once. */
export const computeStatistics = (transactions: TTransaction[]): TTransactionStatistics => {
    const seen = new Map<string, TContractInfo>();
    (transactions ?? []).forEach((transaction, index) => {
        if (transaction.type !== transaction_elements.CONTRACT || typeof transaction.data !== 'object' || !transaction.data) {
            return;
        }
        const data = transaction.data;
        const key = String(data.contract_id ?? data.transaction_ids?.buy ?? `row-${index}`);
        if (!seen.has(key)) seen.set(key, data);
    });

    let won_contracts = 0;
    let lost_contracts = 0;
    let total_stake = 0;
    let total_payout = 0;
    let total_profit = 0;
    let open_contracts = 0;
    let open_stake = 0;

    seen.forEach(data => {
        const buy_price = toNumber(data.buy_price) ?? 0;
        if (!isContractSettled(data) && !data.is_completed) {
            open_contracts += 1;
            open_stake += buy_price;
            return;
        }
        const sell_price = toNumber(data.sell_price);
        let profit = toNumber(data.profit);
        let received = sell_price;
        if (profit === undefined && received !== undefined) profit = received - buy_price;
        if (profit === undefined && data.status === 'won') {
            const potential = toNumber(data.payout);
            if (received === undefined && potential !== undefined) received = potential;
            if (received !== undefined) profit = received - buy_price;
        }
        if (profit === undefined) profit = 0;
        if (received === undefined) received = buy_price + profit;

        total_stake += buy_price;
        total_payout += Math.max(0, received);
        total_profit += profit;
        if (profit > 0) won_contracts += 1;
        else lost_contracts += 1;
    });

    return {
        lost_contracts,
        won_contracts,
        number_of_runs: won_contracts + lost_contracts,
        total_profit: roundTo(total_profit, 8),
        total_payout: roundTo(total_payout, 8),
        total_stake: roundTo(total_stake, 8),
        open_contracts,
        open_stake: roundTo(open_stake, 8),
        realised_profit: roundTo(total_profit, 8),
    };
};

export default class TransactionsStore {
    root_store: RootStore;
    core: TStores;
    disposeReactionsFn: () => void;

    constructor(root_store: RootStore, core: TStores) {
        this.root_store = root_store;
        this.core = core;
        this.is_transaction_details_modal_open = false;
        this.disposeReactionsFn = this.registerReactions();

        makeObservable(this, {
            elements: observable,
            active_transaction_id: observable,
            recovered_completed_transactions: observable,
            recovered_transactions: observable,
            is_called_proposal_open_contract: observable,
            is_transaction_details_modal_open: observable,
            transactions: computed,
            statistics: computed,
            onBotContractEvent: action.bound,
            pushTransaction: action.bound,
            clear: action.bound,
            registerReactions: action.bound,
            recoverPendingContracts: action.bound,
            updateResultsCompletedContract: action.bound,
            sortOutPositionsBeforeAction: action.bound,
            recoverPendingContractsById: action.bound,
        });
    }
    TRANSACTION_CACHE = 'transaction_cache';

    elements: TElement = getStoredItemsByUser(this.TRANSACTION_CACHE, this.core?.client?.loginid, []);
    active_transaction_id: null | number = null;
    recovered_completed_transactions: number[] = [];
    recovered_transactions: number[] = [];
    is_called_proposal_open_contract = false;
    is_transaction_details_modal_open = false;

    get transactions(): TTransaction[] {
        if (this.core?.client?.loginid) return this.elements[this.core?.client?.loginid] ?? [];
        return [];
    }

    get statistics(): TTransactionStatistics {
        return computeStatistics(this.transactions);
    }

    toggleTransactionDetailsModal = (is_open: boolean) => {
        this.is_transaction_details_modal_open = is_open;
    };

    onBotContractEvent(data: TContractInfo) {
        this.pushTransaction(data);
    }

    pushTransaction(data: TContractInfo) {
        const { run_id } = this.root_store.run_panel;
        const current_account = this.core?.client?.loginid as string;
        // Always work on a new array. Changing the old array in place keeps the
        // same reference, so the statistics, the panel and session storage do
        // not see updates after the first event.
        const current_transactions = [...(this.elements[current_account] ?? [])];

        const same_contract_index = current_transactions.findIndex(c => {
            if (typeof c.data === 'string' || !c.data) return false;
            const same_id =
                data.contract_id !== undefined &&
                c.data.contract_id !== undefined &&
                String(c.data.contract_id) === String(data.contract_id);
            const same_buy =
                !!c.data.transaction_ids?.buy &&
                !!data.transaction_ids?.buy &&
                String(c.data.transaction_ids.buy) === String(data.transaction_ids.buy);
            return c.type === transaction_elements.CONTRACT && (same_id || same_buy);
        });

        const previous = same_contract_index >= 0 ? (current_transactions[same_contract_index].data as TContractInfo) : undefined;
        const contract = normaliseContract(data, previous);
        contract.run_id = contract.run_id ?? previous?.run_id ?? run_id;

        if (same_contract_index === -1) {
            // Render a divider if the "run_id" for this contract is different.
            if (current_transactions.length > 0) {
                const temp_contract = current_transactions[0];
                const is_contract = temp_contract.type === transaction_elements.CONTRACT;
                const is_new_run =
                    is_contract &&
                    typeof temp_contract.data === 'object' &&
                    contract.run_id !== temp_contract?.data?.run_id;

                if (is_new_run) {
                    current_transactions.unshift({
                        type: transaction_elements.DIVIDER,
                        data: contract.run_id,
                    });
                }
            }

            current_transactions.unshift({
                type: transaction_elements.CONTRACT,
                data: contract,
            });
        } else {
            // Merge the update into the same contract instead of replacing it.
            current_transactions.splice(same_contract_index, 1, {
                type: transaction_elements.CONTRACT,
                data: contract,
            });
        }

        this.elements = { ...this.elements, [current_account]: current_transactions };
    }

    clear() {
        const current_account = this.core?.client?.loginid as string;
        if (this.elements && this.elements[current_account]?.length > 0) {
            this.elements = { ...this.elements, [current_account]: [] };
        }
        this.recovered_completed_transactions = this.recovered_completed_transactions?.slice(0, 0);
        this.recovered_transactions = this.recovered_transactions?.slice(0, 0);
        this.is_transaction_details_modal_open = false;
    }

    registerReactions() {
        const { client } = this.core;

        // Write transactions to session storage on each change in transaction elements.
        const disposeTransactionElementsListener = reaction(
            () => this.elements[client?.loginid as string],
            elements => {
                const stored_transactions = getStoredItemsByKey(this.TRANSACTION_CACHE, {});
                stored_transactions[client.loginid as string] = elements?.slice(0, 5000) ?? [];
                setStoredItemsByKey(this.TRANSACTION_CACHE, stored_transactions);
            }
        );

        // User could've left the page mid-contract. On initial load, try
        // to recover any pending contracts so we can reflect accurate stats
        // and transactions.
        const disposeRecoverContracts = reaction(
            () => this.transactions.length,
            () => this.recoverPendingContracts()
        );

        return () => {
            disposeTransactionElementsListener();
            disposeRecoverContracts();
        };
    }

    recoverPendingContracts(contract = null) {
        this.transactions.forEach(({ data: trx }) => {
            if (
                typeof trx === 'string' ||
                !trx ||
                trx?.is_completed ||
                !trx?.contract_id ||
                this.recovered_transactions.includes(trx?.contract_id)
            )
                return;
            this.recoverPendingContractsById(trx.contract_id, contract);
        });
    }

    updateResultsCompletedContract(contract: ProposalOpenContract) {
        const { journal, summary_card } = this.root_store;
        const { contract_info } = summary_card;
        const normalized = normaliseContract(contract as unknown as TContractInfo);
        const { currency, profit } = normalized;

        if (contract.contract_id !== contract_info?.contract_id) {
            this.onBotContractEvent(normalized);

            if (contract.contract_id && !this.recovered_transactions.includes(contract.contract_id)) {
                this.recovered_transactions.push(contract.contract_id);
            }
            if (
                contract.contract_id &&
                !this.recovered_completed_transactions.includes(contract.contract_id) &&
                isContractSettled(contract as unknown as TContractInfo)
            ) {
                this.recovered_completed_transactions.push(contract.contract_id);

                journal.onLogSuccess({
                    log_type: Number(profit) > 0 ? LogTypes.PROFIT : LogTypes.LOST,
                    extra: { currency, profit: Number(profit) || 0 },
                });
            }
        }
    }

    sortOutPositionsBeforeAction(positions: TPortfolioPosition[], element_id?: number) {
        positions?.forEach(position => {
            if (!element_id || (element_id && position.id === element_id)) {
                const contract_details = position.contract_info;
                this.updateResultsCompletedContract(contract_details);
            }
        });
    }

    async recoverPendingContractsById(contract_id: number, contract: ProposalOpenContract | null = null) {
        // TODO: need to fix as the portfolio is not available now
        // const positions = this.core.portfolio.positions;
        const positions: unknown[] = [];

        if (contract) {
            this.is_called_proposal_open_contract = true;
            if (contract.contract_id === contract_id) {
                this.updateResultsCompletedContract(contract);
            }
        }

        if (!this.is_called_proposal_open_contract) {
            if (this.core?.client?.loginid) {
                const current_account = this.core?.client?.loginid;
                if (!this.elements[current_account]?.length) {
                    this.sortOutPositionsBeforeAction(positions);
                }

                const elements = this.elements[current_account];
                const [element = null] = elements;
                if (typeof element?.data === 'object' && !element?.data?.profit) {
                    const element_id = element.data.contract_id;
                    this.sortOutPositionsBeforeAction(positions, element_id);
                }
            }
        }
    }
}
