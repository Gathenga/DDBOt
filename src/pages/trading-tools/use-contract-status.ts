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

/**
 * Watches contract updates for the given ids.
 *
 * `api_base` already holds the `proposal_open_contract` WebSocket subscription.
 * This hook only listens to the messages that already arrive, so it opens no
 * second Deriv subscription.
 */
export const useContractStatuses = (contract_ids: number[]): Record<number, TContractStatus> => {
    const key = contract_ids.join(',');
    const [statuses, setStatuses] = React.useState<Record<number, TContractStatus>>({});

    React.useEffect(() => {
        const wanted = key
            ? key
                  .split(',')
                  .map(Number)
                  .filter(id => Number.isFinite(id) && id > 0)
            : [];
        if (!wanted.length) {
            setStatuses({});
            return;
        }

        const api = api_base.api;
        if (!api?.onMessage) return;

        const subscription = api.onMessage().subscribe((message: unknown) => {
            const typed = message as TMessage;
            if (typed?.data?.msg_type !== 'proposal_open_contract') return;
            const raw = typed.data.proposal_open_contract;
            if (!raw) return;
            const next = normaliseContract(raw);
            if (!next || !wanted.includes(next.contract_id)) return;
            setStatuses(previous =>
                previous[next.contract_id] === next ? previous : { ...previous, [next.contract_id]: next }
            );
        });

        return () => subscription.unsubscribe();
    }, [key]);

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
