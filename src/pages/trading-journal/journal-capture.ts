import { api_base } from '@/external/bot-skeleton';
import { applyContractUpdate, getJournalScope, loadJournal, recordDerivPurchase } from './journal-store';
import { TJournalTrade } from './journal-utils';

const BOT_PURCHASE_EVENT = 'davies:trade-purchased';

type TRawContract = {
    contract_id?: unknown;
    is_sold?: unknown;
    status?: unknown;
    profit?: unknown;
    buy_price?: unknown;
    payout?: unknown;
    symbol?: unknown;
    contract_type?: unknown;
    purchase_time?: unknown;
    sell_time?: unknown;
    date_expiry?: unknown;
    loginid?: unknown;
    currency?: unknown;
};

type TMessage = { data?: { msg_type?: string; proposal_open_contract?: TRawContract } };

let started = false;
let watching = false;
let retry_timer: ReturnType<typeof setTimeout> | null = null;
let retries = 0;

const activeScope = (loginid?: unknown): string =>
    getJournalScope(typeof loginid === 'string' && loginid ? loginid : api_base.account_id || '');

const requestContract = async (contract_id: number): Promise<TRawContract | null> => {
    const api = api_base.api;
    if (!api) return null;
    try {
        const response = (await api.send({ proposal_open_contract: 1, contract_id })) as {
            proposal_open_contract?: TRawContract;
            error?: unknown;
        };
        if (response?.error || !response?.proposal_open_contract) return null;
        return response.proposal_open_contract;
    } catch {
        return null;
    }
};

const watcher = () => {
    const api = api_base.api;
    if (!api?.onMessage) return false;

    api.onMessage().subscribe((message: unknown) => {
        const typed = message as TMessage;
        if (typed?.data?.msg_type !== 'proposal_open_contract') return;
        const contract = typed.data.proposal_open_contract;
        if (!contract) return;
        // The existing socket already sends these updates. This listener adds no
        // second subscription; it only reads the contract messages.
        applyContractUpdate(activeScope(contract.loginid), contract);
    });
    watching = true;
    return true;
};

/**
 * Connects the journal to the existing Deriv socket once. It does not open a
 * second WebSocket, and it retries until `api_base` is ready.
 */
export const ensureJournalContractWatcher = (): void => {
    if (watching) return;
    if (watcher()) return;
    if (retry_timer || retries >= 60) return;
    retry_timer = setTimeout(() => {
        retry_timer = null;
        retries += 1;
        ensureJournalContractWatcher();
    }, 2000);
};

const handleBotPurchase = async (event: Event): Promise<void> => {
    const detail = (event as CustomEvent<{ contract_id?: unknown }>).detail;
    const contract_id = Number(detail?.contract_id);
    if (!Number.isFinite(contract_id) || contract_id <= 0) return;

    const existing_scope = activeScope();
    const existing = loadJournal(existing_scope).trades.find(trade => trade.contract_id === contract_id);
    if (existing) return;

    const contract = await requestContract(contract_id);
    if (!contract) return;

    const account = activeScope(contract.loginid);
    recordDerivPurchase(account, {
        account,
        currency:
            typeof contract.currency === 'string' && contract.currency
                ? contract.currency
                : String(api_base.account_info?.currency || 'USD'),
        contract_id,
        symbol: typeof contract.symbol === 'string' ? contract.symbol : '',
        contract_type: typeof contract.contract_type === 'string' ? contract.contract_type : '',
        buy_price: Number.isFinite(Number(contract.buy_price)) ? Number(contract.buy_price) : null,
        payout: Number.isFinite(Number(contract.payout)) ? Number(contract.payout) : null,
        source: 'bot-builder',
    });

    if (contract) applyContractUpdate(account, contract);
};

/**
 * Starts the global capture. Bot Builder purchases reach the journal through a
 * small event from the trade engine, and contract updates come from the
 * existing `proposal_open_contract` messages.
 */
export const initJournalCapture = (): void => {
    if (started || typeof window === 'undefined') return;
    started = true;
    window.addEventListener(BOT_PURCHASE_EVENT, handleBotPurchase as EventListener);
    ensureJournalContractWatcher();
};

const openTradesFor = (scope: string): TJournalTrade[] =>
    loadJournal(scope).trades.filter(trade => trade.outcome === 'open' && trade.contract_id);

/**
 * Asks Deriv once for each open contract of this account and applies the real
 * result. This repairs a contract whose update arrived while the app was away.
 */
export const reconcileOpenTrades = async (scope: string): Promise<number> => {
    const open = openTradesFor(scope).slice(0, 20);
    let updated = 0;
    for (const trade of open) {
        if (!trade.contract_id) continue;
        // eslint-disable-next-line no-await-in-loop
        const contract = await requestContract(trade.contract_id);
        if (!contract) continue;
        if (applyContractUpdate(scope, contract)) updated += 1;
    }
    return updated;
};

export const BOT_PURCHASE_EVENT_NAME = BOT_PURCHASE_EVENT;
