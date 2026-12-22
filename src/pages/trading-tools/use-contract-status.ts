import React from 'react';
import { api_base } from '@/external/bot-skeleton';

export type TContractStatus = {
    contract_id: number;
    is_sold: boolean;
    status: string;
    profit: number;
    buy_price: number;
    payout: number;
    current_spot?: number;
    entry_spot?: number;
    exit_tick?: number;
    sell_price?: number;
    longcode?: string;
    date_expiry?: number;
};

type TRawOpenContract = {
    contract_id?: unknown;
    is_sold?: unknown;
    status?: unknown;
    profit?: unknown;
    buy_price?: unknown;
    payout?: unknown;
    current_spot?: unknown;
    entry_spot?: unknown;
    exit_tick?: unknown;
    sell_price?: unknown;
    longcode?: unknown;
    date_expiry?: unknown;
};

const toNumber = (value: unknown): number | undefined => {
    if (value === undefined || value === null) return undefined;
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
};

const normaliseContract = (raw: TRawOpenContract): TContractStatus | null => {
    const contract_id = toNumber(raw.contract_id);
    if (contract_id === undefined) return null;
    return {
        contract_id,
        is_sold: raw.is_sold === true,
        status: typeof raw.status === 'string' ? raw.status : 'open',
        profit: toNumber(raw.profit) ?? 0,
        buy_price: toNumber(raw.buy_price) ?? 0,
        payout: toNumber(raw.payout) ?? 0,
        current_spot: toNumber(raw.current_spot),
        entry_spot: toNumber(raw.entry_spot),
        exit_tick: toNumber(raw.exit_tick),
        sell_price: toNumber(raw.sell_price),
        longcode: typeof raw.longcode === 'string' ? raw.longcode : undefined,
        date_expiry: toNumber(raw.date_expiry),
    };
};

type TMessage = {
    data?: {
        msg_type?: string;
        proposal_open_contract?: TRawOpenContract;
    };
};

type TSubscriptionRecord = {
    subscription_id?: string;
    cancelled: boolean;
};

type TApiWithSend = {
    send?: (request: unknown) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => {
            unsubscribe: () => void;
        };
    };
};

const forgetSubscription = (subscription_id: string) => {
    const api = api_base.api as TApiWithSend | null;
    try {
        const result = api?.send?.({ forget: subscription_id });
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
            (result as Promise<unknown>).catch(() => undefined);
        }
    } catch {
        // The socket can already be closed. There is nothing to forget then.
    }
};

/**
 * Watches contract updates independently for every confirmed contract id.
 *
 * Each id gets its own `proposal_open_contract` subscription and its own
 * cleanup. The hook also listens to the existing shared stream, so a message
 * that arrives while React is adding a new contract is not lost.
 */
export const useContractStatuses = (contract_ids: number[]): Record<number, TContractStatus> => {
    const key = contract_ids.join(',');
    const [statuses, setStatuses] = React.useState<Record<number, TContractStatus>>({});
    const wanted_ref = React.useRef<Set<number>>(new Set());
    const subscriptions_ref = React.useRef<Map<number, TSubscriptionRecord>>(new Map());
    const sold_ref = React.useRef<Set<number>>(new Set());

    const handleRaw = React.useCallback((raw: TRawOpenContract) => {
        const next = normaliseContract(raw);
        if (!next || !wanted_ref.current.has(next.contract_id)) return;
        if (next.is_sold) sold_ref.current.add(next.contract_id);
        setStatuses(previous => {
            const existing = previous[next.contract_id];
            if (
                existing &&
                existing.is_sold === next.is_sold &&
                existing.status === next.status &&
                existing.profit === next.profit &&
                existing.payout === next.payout &&
                existing.current_spot === next.current_spot &&
                existing.entry_spot === next.entry_spot &&
                existing.exit_tick === next.exit_tick &&
                existing.sell_price === next.sell_price
            ) {
                return previous;
            }
            return { ...previous, [next.contract_id]: next };
        });
    }, []);

    // Listen to the shared connection stream for already-open subscriptions.
    React.useEffect(() => {
        const api = api_base.api as TApiWithSend | null;
        if (!api?.onMessage) return;
        const subscription = api.onMessage().subscribe((message: unknown) => {
            const typed = message as TMessage;
            if (typed?.data?.msg_type !== 'proposal_open_contract') return;
            if (typed.data.proposal_open_contract) handleRaw(typed.data.proposal_open_contract);
        });
        return () => subscription.unsubscribe();
    }, [handleRaw]);

    // Add and remove one independent subscription per contract id.
    React.useEffect(() => {
        const wanted = new Set(
            key
                ? key
                      .split(',')
                      .map(Number)
                      .filter(id => Number.isFinite(id) && id > 0)
                : []
        );
        wanted_ref.current = wanted;
        sold_ref.current = new Set([...sold_ref.current].filter(id => wanted.has(id)));

        const subscriptions = subscriptions_ref.current;
        subscriptions.forEach((record, id) => {
            if (wanted.has(id)) return;
            record.cancelled = true;
            if (record.subscription_id) forgetSubscription(record.subscription_id);
            subscriptions.delete(id);
        });

        if (!wanted.size) {
            setStatuses({});
            return;
        }

        const api = api_base.api as TApiWithSend | null;
        if (!api?.send) return;

        wanted.forEach(id => {
            if (subscriptions.has(id)) return;
            const record: TSubscriptionRecord = { cancelled: false };
            subscriptions.set(id, record);
            try {
                const result = api.send?.({
                    proposal_open_contract: 1,
                    contract_id: id,
                    subscribe: 1,
                });
                if (!result || typeof (result as Promise<unknown>).then !== 'function') return;
                (result as Promise<unknown>)
                    .then(response => {
                        const typed = response as {
                            subscription?: { id?: unknown };
                            proposal_open_contract?: TRawOpenContract;
                        };
                        const subscription_id =
                            typed?.subscription?.id === undefined ? undefined : String(typed.subscription.id);
                        if (record.cancelled || !wanted_ref.current.has(id)) {
                            if (subscription_id) forgetSubscription(subscription_id);
                            subscriptions.delete(id);
                            return;
                        }
                        if (subscription_id) record.subscription_id = subscription_id;
                        if (typed?.proposal_open_contract) handleRaw(typed.proposal_open_contract);
                    })
                    .catch(() => {
                        if (subscriptions.get(id) === record) subscriptions.delete(id);
                    });
            } catch {
                subscriptions.delete(id);
            }
        });

        // A pushed subscription update is the fast path. After a socket
        // reconnect the server subscription can be gone, so also ask Deriv for
        // the status of every contract that is still open. This keeps the
        // settled totals correct without waiting for a push that may not come.
        const poll = window.setInterval(() => {
            const live_api = api_base.api as TApiWithSend | null;
            if (!live_api?.send || !wanted_ref.current.size) return;
            wanted_ref.current.forEach(id => {
                if (sold_ref.current.has(id)) return;
                const record = subscriptions.get(id);
                if (!record || record.cancelled) return;
                try {
                    const check = live_api.send?.({ proposal_open_contract: 1, contract_id: id });
                    if (!check || typeof (check as Promise<unknown>).then !== 'function') return;
                    (check as Promise<{ proposal_open_contract?: TRawOpenContract }>)
                        .then(response => {
                            if (response?.proposal_open_contract && !record.cancelled) {
                                handleRaw(response.proposal_open_contract);
                            }
                        })
                        .catch(() => undefined);
                } catch {
                    // The next poll tries again while the socket is open.
                }
            });
        }, 3000);

        return () => window.clearInterval(poll);
    }, [key, handleRaw]);

    // Never leave a contract stream open after leaving the page.
    React.useEffect(() => {
        const subscriptions = subscriptions_ref.current;
        return () => {
            subscriptions.forEach(record => {
                record.cancelled = true;
                if (record.subscription_id) forgetSubscription(record.subscription_id);
            });
            subscriptions.clear();
        };
    }, []);

    return statuses;
};

export const contractStatusLabel = (status?: TContractStatus): string => {
    if (!status) return 'Waiting for Deriv';
    if (status.is_sold) {
        if (status.status === 'won') return 'Won';
        if (status.status === 'lost') return 'Lost';
        return 'Closed';
    }
    return 'Open';
};
