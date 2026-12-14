import React from 'react';
import {
    closeSession,
    createSession,
    emptyJournal,
    findActiveSession,
    makeJournalId,
    mergeContractUpdate,
    normaliseTags,
    parseJournal,
    roundMoney,
    serialiseJournal,
    TBalanceSource,
    TJournalData,
    TJournalSession,
    TJournalTrade,
    TTradeOutcome,
    TTradeSource,
} from './journal-utils';
import { playTradeSound } from '@/utils/trade-sounds';

export const JOURNAL_KEY_PREFIX = 'davies-journal:';

export const getJournalScope = (loginid?: string): string => loginid || 'guest';
export const getJournalKey = (scope: string): string => `${JOURNAL_KEY_PREFIX}${scope || 'guest'}`;

type TResult<T> = { ok: true; value: T } | { ok: false; error: string };

const listeners = new Map<string, Set<() => void>>();

export const subscribeJournal = (scope: string, listener: () => void): (() => void) => {
    const set = listeners.get(scope) ?? new Set<() => void>();
    set.add(listener);
    listeners.set(scope, set);
    return () => {
        set.delete(listener);
        if (!set.size) listeners.delete(scope);
    };
};

const notify = (scope: string) => {
    listeners.get(scope)?.forEach(listener => listener());
};

const readRaw = (scope: string): string | null => {
    try {
        return window.localStorage.getItem(getJournalKey(scope));
    } catch {
        return null;
    }
};

export const loadJournal = (scope: string): TJournalData => parseJournal(readRaw(scope), scope);

const persist = (scope: string, data: TJournalData): boolean => {
    try {
        window.localStorage.setItem(getJournalKey(scope), serialiseJournal(data));
        notify(scope);
        return true;
    } catch {
        return false;
    }
};

const sortTrades = (trades: TJournalTrade[]): TJournalTrade[] =>
    [...trades].sort((a, b) => b.entry_at - a.entry_at);

export const getTradeByContract = (scope: string, contract_id: number): TJournalTrade | null =>
    loadJournal(scope).trades.find(trade => trade.contract_id === contract_id) ?? null;

export const getActiveSession = (scope: string): TJournalSession | null =>
    findActiveSession(loadJournal(scope).sessions, scope);

type TStartSessionInput = {
    account: string;
    currency: string;
    starting_balance: number | null;
    starting_balance_source: TBalanceSource;
    now?: number;
};

/**
 * Starts one session per account. A second active session is refused so the
 * same trades cannot be counted twice.
 */
export const startJournalSession = (scope: string, input: TStartSessionInput): TResult<TJournalSession> => {
    const data = loadJournal(scope);
    const active = findActiveSession(data.sessions, scope);
    if (active) {
        return { ok: false, error: 'This account already has an active session. End it before you start a new one.' };
    }
    if (input.starting_balance_source === 'deriv' && !(Number(input.starting_balance) > 0)) {
        return { ok: false, error: 'Deriv did not send a balance. Enter the starting balance yourself.' };
    }
    if (input.starting_balance !== null && (!Number.isFinite(input.starting_balance) || input.starting_balance < 0)) {
        return { ok: false, error: 'The starting balance must be zero or more.' };
    }
    if (!input.account) return { ok: false, error: 'The account is not known yet.' };

    const session = createSession({
        account: scope,
        currency: input.currency || 'USD',
        starting_balance: input.starting_balance === null ? null : roundMoney(input.starting_balance),
        starting_balance_source: input.starting_balance_source,
        now: input.now ?? Date.now(),
        id: makeJournalId('sess'),
    });

    if (!persist(scope, { ...data, sessions: [session, ...data.sessions] })) {
        return { ok: false, error: 'The browser could not save the session. Storage may be full or blocked.' };
    }
    return { ok: true, value: session };
};

export const endJournalSession = (
    scope: string,
    input: { ending_balance: number | null; ending_balance_source: TBalanceSource; now?: number }
): TResult<TJournalSession> => {
    const data = loadJournal(scope);
    const active = findActiveSession(data.sessions, scope);
    if (!active) return { ok: false, error: 'There is no active session to end.' };
    if (input.ending_balance !== null && (!Number.isFinite(input.ending_balance) || input.ending_balance < 0)) {
        return { ok: false, error: 'The closing balance must be zero or more.' };
    }

    const completed = closeSession(active, {
        ending_balance: input.ending_balance === null ? null : roundMoney(input.ending_balance),
        ending_balance_source: input.ending_balance_source,
        now: input.now ?? Date.now(),
    });
    const sessions = data.sessions.map(session => (session.id === active.id ? completed : session));

    if (!persist(scope, { ...data, sessions })) {
        return { ok: false, error: 'The browser could not save the session. Storage may be full or blocked.' };
    }
    return { ok: true, value: completed };
};

export type TPurchaseRecordInput = {
    account: string;
    currency: string;
    contract_id: number;
    symbol: string;
    contract_type: string;
    buy_price: number | null;
    payout: number | null;
    source: Exclude<TTradeSource, 'manual-entry'>;
    now?: number;
    notes?: string;
};

/**
 * Records a contract that this app bought. A contract id is stored once, so a
 * repeated event cannot create a second record.
 */
export const recordDerivPurchase = (scope: string, input: TPurchaseRecordInput): TJournalTrade | null => {
    if (!input.contract_id) return null;
    const data = loadJournal(scope);
    const now = input.now ?? Date.now();
    const existing = data.trades.find(trade => trade.contract_id === input.contract_id);
    const active = findActiveSession(data.sessions, scope);

    if (existing) {
        // Keep the real result, but refresh the purchase facts.
        const refreshed: TJournalTrade = {
            ...existing,
            symbol: input.symbol || existing.symbol,
            contract_type: input.contract_type || existing.contract_type,
            buy_price: input.buy_price ?? existing.buy_price,
            payout: input.payout ?? existing.payout,
            updated_at: now,
        };
        const trades = data.trades.map(trade => (trade.id === existing.id ? refreshed : trade));
        persist(scope, { ...data, trades: sortTrades(trades) });
        return refreshed;
    }

    const trade: TJournalTrade = {
        id: makeJournalId('trd'),
        account: scope,
        currency: input.currency || 'USD',
        contract_id: input.contract_id,
        symbol: input.symbol,
        contract_type: input.contract_type,
        buy_price: input.buy_price,
        payout: input.payout,
        profit: null,
        entry_at: now,
        exit_at: null,
        outcome: 'open',
        source: input.source,
        verified: true,
        notes: input.notes ?? '',
        tags: [],
        session_id: active?.id ?? null,
        updated_at: now,
    };

    const trades = [trade, ...data.trades];
    persist(scope, { ...data, trades: sortTrades(trades) });
    // A purchase sound plays once, when the trade is first recorded.
    playTradeSound('purchase');
    return trade;
};

type TContractMessage = {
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
};

/**
 * Applies one real contract update. Returns true only when a stored trade
 * changed, so a repeated message does not write again.
 */
export const applyContractUpdate = (
    scope: string,
    contract: TContractMessage,
    now = Date.now()
): boolean => {
    const contract_id = Number(contract?.contract_id);
    if (!Number.isFinite(contract_id) || contract_id <= 0) return false;

    const data = loadJournal(scope);
    const trade = data.trades.find(item => item.contract_id === contract_id);
    if (!trade) return false;

    const next = mergeContractUpdate(trade, contract, now);
    if (next === trade) return false;

    const trades = data.trades.map(item => (item.id === trade.id ? next : item));
    const saved = persist(scope, { ...data, trades: sortTrades(trades) });

    // Play a result sound only when a real outcome arrives for the first time.
    // An open contract never plays a win or loss sound.
    if (saved && trade.outcome === 'open' && next.outcome !== 'open') {
        if (next.outcome === 'won') playTradeSound('win');
        else if (next.outcome === 'lost') playTradeSound('loss');
    }
    return saved;
};

export type TManualEntryInput = {
    symbol: string;
    contract_type: string;
    buy_price: string;
    payout: string;
    profit: string;
    entry_at: string;
    exit_at: string;
    outcome: TTradeOutcome;
    notes: string;
    tags: string;
};

const toNumberOrNull = (value: string): number | null => {
    if (!value.trim()) return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const toTime = (value: string): number | null => {
    if (!value.trim()) return null;
    const time = new Date(value).getTime();
    return Number.isFinite(time) ? time : null;
};

export const validateManualEntry = (input: TManualEntryInput): string[] => {
    const errors: string[] = [];
    if (!input.symbol.trim()) errors.push('Enter the market or symbol.');
    if (!input.contract_type.trim()) errors.push('Enter the contract type.');

    const buy_price = toNumberOrNull(input.buy_price);
    if (input.buy_price.trim() && (buy_price === null || buy_price < 0)) {
        errors.push('The buy price must be zero or more.');
    }
    const payout = toNumberOrNull(input.payout);
    if (input.payout.trim() && (payout === null || payout < 0)) {
        errors.push('The payout must be zero or more.');
    }
    const profit = toNumberOrNull(input.profit);
    if (input.profit.trim() && profit === null) errors.push('The profit or loss must be a number.');

    if (input.outcome === 'won' && (profit === null || profit <= 0)) {
        errors.push('A winning trade needs a profit above zero.');
    }
    if (input.outcome === 'lost' && (profit === null || profit >= 0)) {
        errors.push('A losing trade needs a profit below zero.');
    }

    const entry_at = toTime(input.entry_at);
    if (entry_at === null) errors.push('Enter a valid entry date and time.');
    const exit_at = toTime(input.exit_at);
    if (input.exit_at.trim() && exit_at === null) errors.push('Enter a valid exit date and time.');
    if (entry_at !== null && exit_at !== null && exit_at < entry_at) {
        errors.push('The exit time cannot be before the entry time.');
    }

    return errors;
};

export const addManualEntry = (
    scope: string,
    input: TManualEntryInput,
    currency: string
): TResult<TJournalTrade> => {
    const errors = validateManualEntry(input);
    if (errors.length) return { ok: false, error: errors.join(' ') };

    const data = loadJournal(scope);
    const active = findActiveSession(data.sessions, scope);
    const now = Date.now();
    const trade: TJournalTrade = {
        id: makeJournalId('trd'),
        account: scope,
        currency: currency || 'USD',
        contract_id: null,
        symbol: input.symbol.trim(),
        contract_type: input.contract_type.trim(),
        buy_price: toNumberOrNull(input.buy_price),
        payout: toNumberOrNull(input.payout),
        profit: toNumberOrNull(input.profit),
        entry_at: toTime(input.entry_at) ?? now,
        exit_at: toTime(input.exit_at),
        outcome: input.outcome,
        source: 'manual-entry',
        verified: false,
        notes: input.notes.trim().slice(0, 1000),
        tags: normaliseTags(input.tags),
        session_id: active?.id ?? null,
        updated_at: now,
    };

    if (!persist(scope, { ...data, trades: sortTrades([trade, ...data.trades]) })) {
        return { ok: false, error: 'The browser could not save the entry. Storage may be full or blocked.' };
    }
    return { ok: true, value: trade };
};

export const updateManualEntry = (
    scope: string,
    id: string,
    input: TManualEntryInput
): TResult<TJournalTrade> => {
    const data = loadJournal(scope);
    const trade = data.trades.find(item => item.id === id);
    if (!trade) return { ok: false, error: 'The entry was not found.' };
    if (trade.verified) return { ok: false, error: 'A real Deriv trade cannot be edited.' };

    const errors = validateManualEntry(input);
    if (errors.length) return { ok: false, error: errors.join(' ') };

    const next: TJournalTrade = {
        ...trade,
        symbol: input.symbol.trim(),
        contract_type: input.contract_type.trim(),
        buy_price: toNumberOrNull(input.buy_price),
        payout: toNumberOrNull(input.payout),
        profit: toNumberOrNull(input.profit),
        entry_at: toTime(input.entry_at) ?? trade.entry_at,
        exit_at: toTime(input.exit_at),
        outcome: input.outcome,
        notes: input.notes.trim().slice(0, 1000),
        tags: normaliseTags(input.tags),
        updated_at: Date.now(),
    };

    const trades = data.trades.map(item => (item.id === id ? next : item));
    if (!persist(scope, { ...data, trades: sortTrades(trades) })) {
        return { ok: false, error: 'The browser could not save the entry. Storage may be full or blocked.' };
    }
    return { ok: true, value: next };
};

export const updateTradeNotes = (scope: string, id: string, notes: string, tags: string): boolean => {
    const data = loadJournal(scope);
    const trade = data.trades.find(item => item.id === id);
    if (!trade) return false;
    const next: TJournalTrade = {
        ...trade,
        notes: notes.trim().slice(0, 1000),
        tags: normaliseTags(tags),
        updated_at: Date.now(),
    };
    const trades = data.trades.map(item => (item.id === id ? next : item));
    return persist(scope, { ...data, trades: sortTrades(trades) });
};

export const deleteManualEntry = (scope: string, id: string): TResult<true> => {
    const data = loadJournal(scope);
    const trade = data.trades.find(item => item.id === id);
    if (!trade) return { ok: false, error: 'The entry was not found.' };
    if (trade.verified) {
        return { ok: false, error: 'A real Deriv trade cannot be deleted. Its notes stay with the record.' };
    }
    return persist(scope, { ...data, trades: data.trades.filter(item => item.id !== id) })
        ? { ok: true, value: true }
        : { ok: false, error: 'The browser could not delete the entry.' };
};

export const clearJournal = (scope: string): boolean => persist(scope, emptyJournal());

export const useJournalData = (scope: string): TJournalData => {
    const [data, setData] = React.useState<TJournalData>(() => loadJournal(scope));

    React.useEffect(() => {
        setData(loadJournal(scope));
        return subscribeJournal(scope, () => setData(loadJournal(scope)));
    }, [scope]);

    return data;
};

export const downloadTextFile = (filename: string, text: string, mime = 'text/csv;charset=utf-8'): void => {
    try {
        const blob = new Blob([text], { type: mime });
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = filename;
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
        // Download is blocked. The caller keeps the page usable.
    }
};

