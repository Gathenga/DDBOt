/**
 * K-FORCE unknown-purchase reconciliation.
 *
 * When a buy request has no clear answer (timeout or a connection drop),
 * K-FORCE never sends the buy again. It reads the real Deriv account instead
 * (open portfolio + recent profit table) and looks for exactly one new
 * contract that matches this signal: same symbol, same contract type, same
 * stake, and a purchase time inside the dispatch window.
 */
import { api_base } from '@/external/bot-skeleton';
import { normaliseContractType } from './kforce-filter';

export type TKforceReconcileQuery = {
    symbol: string;
    contract_type: string;
    barrier: number | null;
    stake: number;
    /** Deriv server epoch seconds window. */
    since_epoch: number;
    until_epoch: number;
    known_ids: Set<number>;
};

export type TKforceReconcileMatch = {
    contract_id: number;
    buy_price: number;
    purchase_time: number;
    symbol: string;
    raw_contract_type: string;
};

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    connection?: { readyState?: number };
};

type TRow = Record<string, unknown>;

const readNumber = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const rowMatchesContract = (row: TRow, contract_type: string): boolean => {
    const explicit = normaliseContractType(row.contract_type);
    if (explicit) return explicit === contract_type;
    const shortcode = String(row.shortcode ?? '').toUpperCase();
    if (!shortcode) return false;
    const tokens = shortcode.split('_');
    return tokens.includes(contract_type);
};

const collect = (rows: unknown, query: TKforceReconcileQuery, out: Map<number, TKforceReconcileMatch>) => {
    if (!Array.isArray(rows)) return;
    const contract_type = normaliseContractType(query.contract_type);
    const symbol = String(query.symbol || '');
    rows.forEach(item => {
        if (!item || typeof item !== 'object') return;
        const row = item as TRow;
        const contract_id = readNumber(row.contract_id);
        const buy_price = readNumber(row.buy_price);
        const purchase_time = readNumber(row.purchase_time);
        if (contract_id === null || buy_price === null || purchase_time === null) return;
        if (query.known_ids.has(contract_id)) return;
        if (symbol && String(row.symbol ?? '') !== symbol) return;
        if (!rowMatchesContract(row, contract_type)) return;
        if (Math.abs(buy_price - query.stake) > 0.005) return;
        if (purchase_time < query.since_epoch || purchase_time > query.until_epoch) return;
        out.set(contract_id, {
            contract_id,
            buy_price,
            purchase_time,
            symbol: String(row.symbol ?? ''),
            raw_contract_type: contract_type,
        });
    });
};

/** Read the Deriv account and return the new contracts that match the query. */
export const reconcileUnknownPurchase = async (query: TKforceReconcileQuery): Promise<TKforceReconcileMatch[]> => {
    const api = api_base.api as unknown as TApiLike | null;
    if (!api || typeof api.send !== 'function') return [];
    const ready_state = api.connection?.readyState;
    if (typeof ready_state === 'number' && ready_state !== 1) return [];
    const matches = new Map<number, TKforceReconcileMatch>();
    const requests: Array<Promise<unknown>> = [
        Promise.resolve(api.send({ profit_table: 1, description: 1, limit: 25 })),
        Promise.resolve(api.send({ portfolio: 1 })),
    ];
    const results = await Promise.allSettled(requests);
    results.forEach(result => {
        if (result.status !== 'fulfilled') return;
        const response = result.value as {
            profit_table?: { transactions?: unknown };
            portfolio?: { contracts?: unknown };
            error?: unknown;
        };
        if (response?.error) return;
        if (response?.profit_table) collect(response.profit_table.transactions, query, matches);
        if (response?.portfolio) collect(response.portfolio.contracts, query, matches);
    });
    return Array.from(matches.values()).sort((a, b) => a.purchase_time - b.purchase_time);
};
