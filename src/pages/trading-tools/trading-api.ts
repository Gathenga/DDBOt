import { api_base } from '@/external/bot-skeleton';
import { getJournalScope, recordDerivPurchase } from '@/pages/trading-journal/journal-store';
import { buildProposalRequest, formatApiError, TInstrument } from './trading-tools-utils';

export type TProposal = {
    id: string;
    ask_price: number;
    payout: number;
    spot?: number;
    longcode?: string;
    display_value?: string;
    contract_type: string;
    symbol: string;
    date_expiry?: number;
};

export type TApiFailureDetails = {
    error_code?: string;
    error_source?: 'api' | 'transport';
    retry_after_ms?: number;
    request_id?: number;
};

export type TProposalResult =
    | { ok: true; proposal: TProposal; request_id?: number }
    | ({ ok: false; error: string } & TApiFailureDetails);

export type TPurchaseResult =
    | { ok: true; purchase: TPurchase; request_id?: number }
    | ({ ok: false; error: string } & TApiFailureDetails);

/** Monotonic request identifier so every quote and buy maps to one log row. */
let request_sequence = 0;
export const nextRequestId = (): number => {
    request_sequence += 1;
    return request_sequence;
};

/** Proposal ids already sent to Deriv. The same id is never bought twice. */
const sent_buy_ids = new Set<string>();

const readFailureDetails = (error: unknown, source: 'api' | 'transport'): TApiFailureDetails => {
    if (!error || typeof error !== 'object') return { error_source: source };
    const record = error as Record<string, unknown>;
    const nested =
        record.error && typeof record.error === 'object' ? (record.error as Record<string, unknown>) : undefined;
    const code =
        typeof nested?.code === 'string' && nested.code
            ? nested.code
            : typeof record.code === 'string' && record.code
              ? record.code
              : undefined;
    const raw_retry_ms = nested?.retry_after_ms ?? record.retry_after_ms;
    const raw_retry_seconds = nested?.retry_after ?? record.retry_after;
    let retry_after_ms: number | undefined;
    if (typeof raw_retry_ms === 'number' && Number.isFinite(raw_retry_ms) && raw_retry_ms > 0) {
        retry_after_ms = raw_retry_ms;
    } else if (typeof raw_retry_seconds === 'number' && Number.isFinite(raw_retry_seconds) && raw_retry_seconds > 0) {
        retry_after_ms = raw_retry_seconds <= 120 ? raw_retry_seconds * 1000 : raw_retry_seconds;
    }
    return {
        error_code: code,
        error_source: nested ? 'api' : source,
        retry_after_ms,
    };
};

const failureSource = (error: unknown): 'api' | 'transport' =>
    !!error && typeof error === 'object' && 'error' in error && !!(error as { error?: unknown }).error
        ? 'api'
        : 'transport';

export type TContractOffer = {
    contract_type: string;
    contract_category?: string;
    contract_display?: string;
    min_duration?: string;
    max_duration?: string;
};

const offers_cache = new Map<string, { at: number; offers: TContractOffer[] }>();
const OFFERS_CACHE_MS = 5 * 60 * 1000;

/**
 * Ask Deriv which contracts the selected market really offers. Results are
 * cached briefly per symbol. An empty list means the request failed or the
 * market offers nothing, so no unsupported contract is ever shown.
 */
export const fetchContractOffers = async (symbol: string): Promise<TContractOffer[]> => {
    if (!symbol) return [];
    const cached = offers_cache.get(symbol);
    if (cached && Date.now() - cached.at < OFFERS_CACHE_MS) return cached.offers;
    const api = getApi();
    if (!api) return [];
    try {
        const response = (await api.send({ contracts_for: symbol })) as {
            contracts_for?: unknown;
            error?: unknown;
        };
        if (response?.error || !response?.contracts_for) return [];
        const raw = response.contracts_for as { available?: unknown[] } | unknown[];
        const list = Array.isArray(raw) ? raw : Array.isArray(raw.available) ? raw.available : [];
        const offers: TContractOffer[] = list
            .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
            .map(item => ({
                contract_type: String(item.contract_type ?? '').toUpperCase(),
                contract_category: typeof item.contract_category === 'string' ? item.contract_category : undefined,
                contract_display: typeof item.contract_display === 'string' ? item.contract_display : undefined,
                min_duration: typeof item.min_contract_duration === 'string' ? item.min_contract_duration : undefined,
                max_duration: typeof item.max_contract_duration === 'string' ? item.max_contract_duration : undefined,
            }))
            .filter(item => item.contract_type);
        offers_cache.set(symbol, { at: Date.now(), offers });
        return offers;
    } catch {
        return [];
    }
};

type TRawProposal = {
    id?: unknown;
    ask_price?: unknown;
    payout?: unknown;
    spot?: unknown;
    longcode?: unknown;
    display_value?: unknown;
    contract_type?: unknown;
    symbol?: unknown;
    date_expiry?: unknown;
};

const getApi = () => api_base.api;

/**
 * Ask Deriv for a real proposal (a live quote). This does not buy anything.
 * The ask price and the payout come from Deriv, never from the app.
 */
export const requestProposal = async (instrument: TInstrument, currency: string): Promise<TProposalResult> => {
    const api = getApi();
    const request_id = nextRequestId();
    if (!api) return { ok: false, error: 'Deriv is not connected. No quote can be requested.', request_id };

    try {
        const response = (await api.send({
            ...buildProposalRequest(instrument, currency),
            req_id: request_id,
        })) as {
            proposal?: TRawProposal;
            error?: unknown;
        };

        if (response?.error) {
            return {
                ok: false,
                error: formatApiError(response.error),
                ...readFailureDetails(response.error, 'api'),
                request_id,
            };
        }

        const proposal = response?.proposal;
        if (!proposal || proposal.id === undefined || proposal.ask_price === undefined) {
            return { ok: false, error: 'Deriv did not return a proposal for these trade details.', request_id };
        }

        return {
            ok: true,
            request_id,
            proposal: {
                id: String(proposal.id),
                ask_price: Number(proposal.ask_price),
                payout: Number(proposal.payout ?? 0),
                spot: proposal.spot === undefined ? undefined : Number(proposal.spot),
                longcode: typeof proposal.longcode === 'string' ? proposal.longcode : undefined,
                display_value: typeof proposal.display_value === 'string' ? proposal.display_value : undefined,
                contract_type: String(proposal.contract_type ?? instrument.contract_type),
                symbol: String(proposal.symbol ?? instrument.symbol),
                date_expiry: proposal.date_expiry === undefined ? undefined : Number(proposal.date_expiry),
            },
        };
    } catch (error) {
        return {
            ok: false,
            error: formatApiError(error),
            ...readFailureDetails(error, failureSource(error)),
            request_id,
        };
    }
};

export type TPurchase = {
    contract_id: number;
    transaction_id: number;
    buy_price: number;
    payout: number;
    longcode?: string;
};

export type TPurchaseContext = {
    account: string;
    currency: string;
    source: 'manual-trader' | 'bulk-trader' | 'signal-trader';
    symbol: string;
    contract_type: string;
};

/**
 * Buy one proposal. The caller must show a confirmation first and must lock the
 * trade id, so a second click cannot send a second purchase.
 *
 * When a context is given, the real purchase is also written to the trading
 * journal. The journal never sends a trade.
 */
export const buyProposal = async (
    proposal: Pick<TProposal, 'id' | 'ask_price'>,
    context?: TPurchaseContext
): Promise<TPurchaseResult> => {
    const api = getApi();
    const request_id = nextRequestId();
    if (!api) return { ok: false, error: 'Deriv is not connected. The purchase was not sent.', request_id };
    if (!proposal.id || sent_buy_ids.has(String(proposal.id))) {
        return {
            ok: false,
            error: 'This proposal was already submitted for purchase. A fresh quote is needed.',
            error_code: 'DuplicatePurchaseBlocked',
            error_source: 'api',
            request_id,
        };
    }
    sent_buy_ids.add(String(proposal.id));
    if (sent_buy_ids.size > 1000) {
        const oldest = sent_buy_ids.values().next().value;
        if (oldest !== undefined) sent_buy_ids.delete(oldest);
    }

    try {
        const response = (await api.send({ buy: proposal.id, price: proposal.ask_price, req_id: request_id })) as {
            buy?: {
                contract_id?: unknown;
                transaction_id?: unknown;
                buy_price?: unknown;
                payout?: unknown;
                longcode?: unknown;
            };
            error?: unknown;
        };

        if (response?.error) {
            return {
                ok: false,
                error: formatApiError(response.error),
                ...readFailureDetails(response.error, 'api'),
                request_id,
            };
        }

        const buy = response?.buy;
        if (!buy || buy.contract_id === undefined) {
            return {
                ok: false,
                error: 'Deriv did not confirm the purchase. Check the open contracts before trying again.',
                error_source: 'api',
                request_id,
            };
        }

        const purchase: TPurchase = {
            contract_id: Number(buy.contract_id),
            transaction_id: Number(buy.transaction_id ?? 0),
            buy_price: Number(buy.buy_price ?? proposal.ask_price),
            payout: Number(buy.payout ?? 0),
            longcode: typeof buy.longcode === 'string' ? buy.longcode : undefined,
        };

        if (context) {
            recordDerivPurchase(getJournalScope(context.account), {
                account: getJournalScope(context.account),
                currency: context.currency,
                contract_id: purchase.contract_id,
                symbol: context.symbol,
                contract_type: context.contract_type,
                buy_price: purchase.buy_price,
                payout: purchase.payout || null,
                source: context.source,
            });
        }

        return { ok: true, purchase, request_id };
    } catch (error) {
        return {
            ok: false,
            error: formatApiError(error),
            ...readFailureDetails(error, failureSource(error)),
            request_id,
        };
    }
};
