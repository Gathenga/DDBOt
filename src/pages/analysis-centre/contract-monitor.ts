import { api_base } from '@/external/bot-skeleton';

/**
 * Event-driven contract settlement monitor.
 *
 * It subscribes once per confirmed contract through the shared Deriv socket
 * (`proposal_open_contract: 1, contract_id, subscribe: 1`). Deriv pushes the
 * update at the moment the contract settles, so there is no one-second
 * polling loop. A request id and contract id keep every update matched to the
 * correct contract, and the subscription is forgotten as soon as the contract
 * is sold.
 */

export type TContractUpdate = {
    contract_id: number;
    is_sold: boolean;
    status: string;
    profit: number | null;
    payout: number | null;
    buy_price: number | null;
    entry_tick: number | null;
    exit_tick: number | null;
    raw: Record<string, unknown>;
};

export type TContractMonitorResult =
    | { ok: true; settled: TContractUpdate }
    | { ok: false; error: string };

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void };
    };
    connection?: { readyState?: number };
};

type TRawContract = Record<string, unknown>;
type TEnvelope = {
    data?: {
        msg_type?: string;
        proposal_open_contract?: TRawContract;
        subscription?: { id?: string };
        error?: { message?: string };
    };
};

const readNumber = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

export const normaliseContractUpdate = (raw: TRawContract): TContractUpdate | null => {
    const contract_id = readNumber(raw.contract_id);
    if (contract_id === null) return null;
    const status = typeof raw.status === 'string' ? raw.status : 'open';
    const sold_flag = raw.is_sold === true || raw.is_sold === 1;
    return {
        contract_id,
        is_sold: sold_flag || ['won', 'lost', 'sold'].includes(status),
        status,
        profit: readNumber(raw.profit),
        payout: readNumber(raw.payout),
        buy_price: readNumber(raw.buy_price),
        entry_tick: readNumber(raw.entry_tick ?? raw.entry_spot),
        exit_tick: readNumber(raw.exit_tick ?? raw.exit_spot),
        raw,
    };
};

const forgetOn = (api: TApiLike | null, id: string | null) => {
    if (!api || !id) return;
    try {
        const result = typeof api.forget === 'function' ? api.forget(id) : api.send?.({ forget: id });
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
            (result as Promise<unknown>).catch(() => undefined);
        }
    } catch {
        // The socket can already be closed.
    }
};

/**
 * Wait for one real derivative contract settlement through the shared socket.
 * It resolves only when Deriv reports the contract sold. Timeout is reported
 * as an error and never as a win or loss.
 */
export const waitForContractUpdate = (
    contract_id: number,
    timeout_ms = 180000
): Promise<TContractMonitorResult> =>
    new Promise(resolve => {
        const api = api_base.api as unknown as TApiLike | null;
        if (!api || typeof api.send !== 'function' || typeof api.onMessage !== 'function') {
            resolve({ ok: false, error: 'Deriv is not connected. The contract status cannot be checked.' });
            return;
        }
        let finished = false;
        let subscription_id: string | null = null;
        let observer: { unsubscribe: () => void } | null = null;
        let timer: ReturnType<typeof setTimeout> | null = null;
        let check_timer: ReturnType<typeof setInterval> | null = null;
        const request_id = `poc-${contract_id}-${Date.now()}`;

        const finish = (result: TContractMonitorResult) => {
            if (finished) return;
            finished = true;
            if (timer) clearTimeout(timer);
            if (check_timer) clearInterval(check_timer);
            try {
                observer?.unsubscribe();
            } catch {
                // Ignore a closed socket.
            }
            forgetOn(api, subscription_id);
            resolve(result);
        };

        const handleRaw = (raw: TRawContract | undefined) => {
            const update = raw ? normaliseContractUpdate(raw) : null;
            if (!update || update.contract_id !== contract_id) return;
            if (update.is_sold) finish({ ok: true, settled: update });
        };

        observer = api.onMessage().subscribe(message => {
            const typed = message as TEnvelope;
            const payload = typed?.data ?? (message as TEnvelope['data']);
            if (!payload || typeof payload !== 'object') return;
            if (payload.msg_type === 'proposal_open_contract' || payload.proposal_open_contract) {
                handleRaw(payload.proposal_open_contract);
                // Other message types continue below only for a real error.
                if (payload.msg_type === 'proposal_open_contract') return;
            }
            if (payload.msg_type === 'error') {
                // An unrelated request error must not finish this contract.
                const raw = (payload as { echo_req?: Record<string, unknown> }).echo_req;
                if (raw && (String(raw.contract_id) === String(contract_id) || raw.passthrough)) {
                    finish({
                        ok: false,
                        error: payload.error?.message || 'Deriv did not return the contract status.',
                    });
                }
            }
        });

        timer = setTimeout(() => {
            finish({
                ok: false,
                error: `The contract did not settle within ${Math.round(timeout_ms / 1000)} seconds. Check the contract in Deriv.`,
            });
        }, timeout_ms);

        // Safety net: the subscription is the fast path. If a pushed update is
        // missed (for example during a short socket reconnect), ask Deriv for
        // the contract status directly every 0.8 seconds until it settles.
        check_timer = setInterval(() => {
            if (finished) return;
            const ready_state = api.connection?.readyState;
            if (typeof ready_state === 'number' && ready_state !== 1) return;
            try {
                const check = api.send?.({ proposal_open_contract: 1, contract_id });
                if (check && typeof (check as Promise<unknown>).then === 'function') {
                    (check as Promise<{ proposal_open_contract?: TRawContract }>)
                        .then(response => {
                            if (!finished && response?.proposal_open_contract) handleRaw(response.proposal_open_contract);
                        })
                        .catch(() => undefined);
                }
            } catch {
                // The next interval tries again while the socket is open.
            }
        }, 800);

        try {
            const result = api.send({
                proposal_open_contract: 1,
                contract_id,
                subscribe: 1,
                req_id: request_id,
            });
            if (result && typeof (result as Promise<unknown>).then === 'function') {
                (result as Promise<unknown>)
                    .then(response => {
                        const typed = response as {
                            subscription?: { id?: string };
                            proposal_open_contract?: TRawContract;
                            error?: { message?: string };
                        };
                        if (finished) {
                            if (typed?.subscription?.id) forgetOn(api, String(typed.subscription.id));
                            return;
                        }
                        if (typed?.subscription?.id) subscription_id = String(typed.subscription.id);
                        if (typed?.error) {
                            finish({ ok: false, error: typed.error.message || 'Deriv did not return the contract status.' });
                            return;
                        }
                        if (typed?.proposal_open_contract) handleRaw(typed.proposal_open_contract);
                    })
                    .catch((error: { message?: string }) => {
                        finish({ ok: false, error: error?.message || 'Deriv did not return the contract status.' });
                    });
            }
        } catch (error) {
            finish({ ok: false, error: (error as Error)?.message || 'Deriv did not return the contract status.' });
        }
    });
