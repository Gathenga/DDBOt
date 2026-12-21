import { api_base } from '@/external/bot-skeleton';
import { buildProposalRequest, formatApiError, type TInstrument } from '@/pages/trading-tools/trading-tools-utils';

/**
 * Streaming Deriv proposal cache for the Digit Scanner execution engine.
 *
 * A single `proposal: 1, subscribe: 1` request is kept open on the shared
 * Deriv WebSocket. Deriv pushes a fresh proposal (new id, ask price and
 * payout) whenever the quote changes. On an eligible tick the engine can buy
 * immediately with the newest proposal instead of waiting one extra network
 * round trip for a fresh quote.
 *
 * Safety rules:
 *  - A proposal is reused only while the same socket is open and the quote is
 *    younger than MAX_PREPARED_AGE_MS.
 *  - A proposal id is never used twice. After a buy the id is marked consumed.
 *  - The stream does not block a trade. If no fresh prepared proposal exists,
 *    the caller requests a normal proposal and buys with that.
 *  - A rejected (PriceMoved / InvalidContractProposal) buy gets a fresh quote
 *    and a retry; the rejected id is never sent again.
 */

export const MAX_PREPARED_AGE_MS = 8000;

export type TPreparedProposal = {
    key: string;
    id: string;
    ask_price: number;
    payout: number;
    contract_type: string;
    symbol: string;
    received_at: number;
    received_perf: number;
    server_time: number | null;
};

export type TProposalStreamStatus = 'idle' | 'arming' | 'ready' | 'error';

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void };
    };
    connection?: { readyState?: number };
};

type TRawProposal = {
    id?: unknown;
    ask_price?: unknown;
    payout?: unknown;
    contract_type?: unknown;
    symbol?: unknown;
    date_expiry?: unknown;
};

type TEnvelope = {
    data?: {
        msg_type?: string;
        proposal?: TRawProposal;
        passthrough?: { purpose?: string; key?: string };
        echo_req?: Record<string, unknown>;
        error?: { message?: string; code?: string };
    };
};

const STREAM_PURPOSE = 'khabib-scanner-proposal';
const perf = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

export const proposalKey = (instrument: TInstrument, currency: string): string =>
    [
        instrument.symbol,
        instrument.contract_type,
        instrument.duration,
        instrument.duration_unit,
        instrument.prediction,
        String(instrument.stake),
        String(currency || '').toUpperCase(),
    ].join('|');

class ProposalStream {
    private api: TApiLike | null = null;
    private observer: { unsubscribe: () => void } | null = null;
    private subscription_id: string | null = null;
    private key: string | null = null;
    private latest: TPreparedProposal | null = null;
    private consumed = new Set<string>();
    private request_seq = 0;
    private status: TProposalStreamStatus = 'idle';
    private last_error = '';
    private on_status: ((status: TProposalStreamStatus, error: string) => void) | null = null;

    setStatusListener(listener: ((status: TProposalStreamStatus, error: string) => void) | null): void {
        this.on_status = listener;
    }

    getStatus(): TProposalStreamStatus {
        return this.status;
    }

    getLastError(): string {
        return this.last_error;
    }

    private setStatus(status: TProposalStreamStatus, error = '') {
        this.status = status;
        this.last_error = error;
        this.on_status?.(status, error);
    }

    private forget(api: TApiLike | null, id: string | null) {
        if (!api || !id) return;
        try {
            const result = typeof api.forget === 'function' ? api.forget(id) : api.send?.({ forget: id });
            if (result && typeof (result as Promise<unknown>).catch === 'function') {
                (result as Promise<unknown>).catch(() => undefined);
            }
        } catch {
            // The socket can already be closed.
        }
    }

    private detach() {
        this.request_seq += 1;
        try {
            this.observer?.unsubscribe();
        } catch {
            // Ignore.
        }
        this.observer = null;
        this.forget(this.api, this.subscription_id);
        this.subscription_id = null;
        this.api = null;
    }

    disarm(): void {
        this.detach();
        this.key = null;
        this.latest = null;
        this.consumed.clear();
        this.setStatus('idle');
    }

    private handleProposal(raw: TRawProposal, key: string) {
        if (!raw || raw.id === undefined || raw.ask_price === undefined) return;
        const id = String(raw.id);
        if (this.consumed.has(id)) return;
        const receive_wall = Date.now();
        const proposal: TPreparedProposal = {
            key,
            id,
            ask_price: Number(raw.ask_price),
            payout: Number(raw.payout ?? 0),
            contract_type: String(raw.contract_type ?? ''),
            symbol: String(raw.symbol ?? ''),
            received_at: receive_wall,
            received_perf: perf(),
            server_time: raw.date_expiry === undefined ? null : Number(raw.date_expiry),
        };
        if (this.key === key) {
            this.latest = proposal;
            this.setStatus('ready');
        }
    }

    /**
     * Keep one streaming proposal subscription for this exact instrument.
     * Calling arm again with the same key and live socket is a no-op, so no
     * duplicate subscription is created.
     */
    arm(instrument: TInstrument, currency: string): void {
        const api = api_base.api as unknown as TApiLike | null;
        if (!api || typeof api.send !== 'function' || typeof api.onMessage !== 'function') {
            this.setStatus('error', 'Deriv is not connected. A prepared quote is not available.');
            return;
        }
        const ready_state = api.connection?.readyState;
        if (typeof ready_state === 'number' && ready_state !== 1) {
            this.setStatus('error', 'The Deriv connection is not open. A prepared quote is not available.');
            return;
        }
        const key = proposalKey(instrument, currency);
        if (this.key === key && this.api === api && this.observer && this.status !== 'error') {
            return;
        }
        this.detach();
        this.key = key;
        this.latest = null;
        this.consumed.clear();
        this.api = api;
        this.request_seq += 1;
        const token = this.request_seq;
        this.setStatus('arming');

        this.observer = api.onMessage().subscribe(message => {
            const typed = message as TEnvelope;
            const payload = typed?.data ?? (message as TEnvelope['data']);
            if (!payload || typeof payload !== 'object') return;
            if (payload.msg_type === 'proposal') {
                const purpose = payload.passthrough?.purpose;
                const echo_key = payload.passthrough?.key;
                if (purpose !== STREAM_PURPOSE || echo_key !== key) return;
                if (token !== this.request_seq || this.key !== key) return;
                if (payload.proposal) this.handleProposal(payload.proposal, key);
                return;
            }
            if (payload.msg_type === 'error') {
                const echo = payload.echo_req ?? {};
                if (echo.passthrough && (echo.passthrough as { purpose?: string }).purpose !== STREAM_PURPOSE) return;
                if (echo.contract_type || echo.purpose) {
                    if (token !== this.request_seq || this.key !== key) return;
                    this.setStatus('error', payload.error?.message || 'The proposal stream failed.');
                }
            }
        });

        const request = {
            ...buildProposalRequest(instrument, currency),
            subscribe: 1,
            passthrough: { purpose: STREAM_PURPOSE, key },
        };

        try {
            const result = api.send(request);
            if (result && typeof (result as Promise<unknown>).then === 'function') {
                (result as Promise<unknown>)
                    .then(response => {
                        const typed = response as {
                            proposal?: TRawProposal;
                            subscription?: { id?: string };
                            error?: { message?: string };
                        };
                        if (token !== this.request_seq || this.key !== key) {
                            if (typed?.subscription?.id) this.forget(api, String(typed.subscription.id));
                            return;
                        }
                        if (typed?.error) {
                            this.setStatus('error', typed.error.message || 'The proposal stream failed.');
                            return;
                        }
                        if (typed?.subscription?.id) this.subscription_id = String(typed.subscription.id);
                        if (typed?.proposal) this.handleProposal(typed.proposal, key);
                    })
                    .catch((error: { message?: string }) => {
                        if (token !== this.request_seq) return;
                        this.setStatus('error', error?.message || formatApiError(error));
                    });
            }
        } catch (error) {
            this.setStatus('error', (error as Error)?.message || 'The proposal stream failed.');
        }
    }

    /** Newest prepared proposal when it is fresh and unused, otherwise null. */
    getFresh(max_age_ms = MAX_PREPARED_AGE_MS): { proposal: TPreparedProposal; age_ms: number } | null {
        if (!this.latest || !this.key) return null;
        const api = api_base.api as unknown as TApiLike | null;
        if (!api || api !== this.api) return null;
        const ready_state = api.connection?.readyState;
        if (typeof ready_state === 'number' && ready_state !== 1) return null;
        if (this.consumed.has(this.latest.id)) return null;
        const age_ms = Math.max(0, perf() - this.latest.received_perf);
        if (!Number.isFinite(age_ms) || age_ms > max_age_ms) return null;
        return { proposal: this.latest, age_ms };
    }

    /** Mark a proposal id as used so it can never be sent to Deriv twice. */
    consume(id: string): void {
        this.consumed.add(id);
        if (this.latest?.id === id) this.latest = null;
    }

    /** Used by tests and on session end. */
    resetForTests(): void {
        this.detach();
        this.key = null;
        this.latest = null;
        this.consumed.clear();
        this.status = 'idle';
        this.last_error = '';
        this.on_status = null;
    }
}

export const scannerProposalStream = new ProposalStream();
export { ProposalStream };
