/**
 * K-FORCE contract watcher.
 *
 * Watches ONE real Deriv contract through the shared socket and reports:
 *  - the server-confirmed entry (entry tick / entry spot and its server epoch)
 *  - the settlement (profit, payout, exit spot and its epoch)
 *  - a timeout when Deriv never confirms the settlement
 *
 * The entry is read from `proposal_open_contract`. When Deriv does not report
 * an entry tick, the spot stays null. K-FORCE never guesses an entry spot.
 */
import { api_base } from '@/external/bot-skeleton';

export type TKforceContractEntry = {
    contract_id: number;
    spot: number | null;
    epoch: number | null;
};

export type TKforceContractSettlement = {
    contract_id: number;
    profit: number;
    payout: number | null;
    status: string;
    exit_spot: number | null;
    exit_epoch: number | null;
};

export type TKforceContractEvent =
    | { type: 'entry'; entry: TKforceContractEntry }
    | { type: 'settled'; settlement: TKforceContractSettlement }
    | { type: 'unconfirmed'; contract_id: number; error: string };

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => { subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void } };
    connection?: { readyState?: number };
};
type TRawContract = Record<string, unknown>;
type TEnvelope = {
    data?: {
        msg_type?: string;
        proposal_open_contract?: TRawContract;
        subscription?: { id?: string };
        error?: { message?: string };
        echo_req?: Record<string, unknown>;
    };
};

const readNumber = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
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

export const watchKforceContract = (
    contract_id: number,
    on_event: (event: TKforceContractEvent) => void,
    timeout_ms = 180000
): (() => void) => {
    let cancelled = false;
    let finished = false;
    let subscription_id: string | null = null;
    let observer: { unsubscribe: () => void } | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let poll_timer: ReturnType<typeof setInterval> | null = null;
    let last_entry_spot: number | null = null;
    let last_entry_epoch: number | null = null;
    let entry_sent = false;

    const api = (api_base.api ?? null) as unknown as TApiLike | null;

    const cleanup = () => {
        if (timer) clearTimeout(timer);
        if (poll_timer) clearInterval(poll_timer);
        timer = null;
        poll_timer = null;
        try {
            observer?.unsubscribe();
        } catch {
            // Ignore a closed socket.
        }
        observer = null;
        forgetOn(api, subscription_id);
        subscription_id = null;
    };

    const finish = () => {
        finished = true;
        cleanup();
    };

    const emit = (event: TKforceContractEvent) => {
        if (cancelled) return;
        try {
            on_event(event);
        } catch (error) {
            // eslint-disable-next-line no-console
            console.error('K-FORCE contract watcher callback failed', error);
        }
    };

    const handleRaw = (raw: TRawContract | undefined) => {
        if (finished || cancelled || !raw) return;
        if (Number(raw.contract_id) !== Number(contract_id)) return;
        const status = typeof raw.status === 'string' ? raw.status : 'open';
        const is_sold = raw.is_sold === true || raw.is_sold === 1 || ['won', 'lost', 'sold'].includes(status);

        const entry_spot = readNumber(raw.entry_tick ?? raw.entry_spot);
        const entry_epoch = readNumber(raw.entry_tick_time ?? raw.entry_spot_time);
        if (entry_spot !== null && (!entry_sent || entry_spot !== last_entry_spot || entry_epoch !== last_entry_epoch)) {
            entry_sent = true;
            last_entry_spot = entry_spot;
            last_entry_epoch = entry_epoch;
            emit({ type: 'entry', entry: { contract_id, spot: entry_spot, epoch: entry_epoch } });
        }

        if (is_sold) {
            const profit = readNumber(raw.profit);
            if (profit === null) return;
            const settlement: TKforceContractSettlement = {
                contract_id,
                profit,
                payout: readNumber(raw.payout),
                status,
                exit_spot: readNumber(raw.exit_tick ?? raw.exit_spot),
                exit_epoch: readNumber(raw.exit_tick_time ?? raw.exit_spot_time ?? raw.sell_time),
            };
            finish();
            emit({ type: 'settled', settlement });
        }
    };

    if (!api || typeof api.send !== 'function' || typeof api.onMessage !== 'function') {
        setTimeout(() => {
            if (cancelled) return;
            finish();
            emit({ type: 'unconfirmed', contract_id, error: 'Deriv is not connected. The contract status cannot be checked.' });
        }, 0);
        return () => {
            cancelled = true;
            cleanup();
        };
    }

    observer = api.onMessage().subscribe(message => {
        const typed = message as TEnvelope;
        const payload = typed?.data ?? (message as TEnvelope['data']);
        if (!payload || typeof payload !== 'object') return;
        if (payload.msg_type === 'proposal_open_contract') {
            handleRaw(payload.proposal_open_contract);
            return;
        }
        if (payload.msg_type === 'error') {
            const echo = payload.echo_req ?? {};
            if (echo && String(echo.contract_id ?? '') === String(contract_id) && echo.proposal_open_contract !== undefined) {
                finish();
                emit({
                    type: 'unconfirmed',
                    contract_id,
                    error: payload.error?.message || 'Deriv did not return the contract status.',
                });
            }
        }
    });

    timer = setTimeout(() => {
        if (finished || cancelled) return;
        finish();
        emit({
            type: 'unconfirmed',
            contract_id,
            error: `Deriv did not confirm the settlement within ${Math.round(timeout_ms / 1000)} seconds.`,
        });
    }, timeout_ms);

    // The subscription is the fast path. If a push is missed (short socket
    // reconnect), ask Deriv directly every 2.5 seconds until it settles.
    poll_timer = setInterval(() => {
        if (finished || cancelled) return;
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
    }, 2500);

    try {
        const request_id = `kforce-poc-${contract_id}-${Date.now()}`;
        const result = api.send({
            proposal_open_contract: 1,
            contract_id,
            subscribe: 1,
            req_id: request_id,
        });
        if (result && typeof (result as Promise<unknown>).then === 'function') {
            (result as Promise<{
                subscription?: { id?: string };
                proposal_open_contract?: TRawContract;
                error?: { message?: string };
            }>)
                .then(response => {
                    if (cancelled || finished) {
                        if (response?.subscription?.id) forgetOn(api, String(response.subscription.id));
                        return;
                    }
                    if (response?.subscription?.id) subscription_id = String(response.subscription.id);
                    if (response?.error) {
                        finish();
                        emit({
                            type: 'unconfirmed',
                            contract_id,
                            error: response.error.message || 'Deriv did not return the contract status.',
                        });
                        return;
                    }
                    if (response?.proposal_open_contract) handleRaw(response.proposal_open_contract);
                })
                .catch((error: { message?: string }) => {
                    if (cancelled || finished) return;
                    finish();
                    emit({
                        type: 'unconfirmed',
                        contract_id,
                        error: error?.message || 'Deriv did not return the contract status.',
                    });
                });
        }
    } catch (error) {
        finish();
        emit({
            type: 'unconfirmed',
            contract_id,
            error: (error as Error)?.message || 'Deriv did not return the contract status.',
        });
    }

    return () => {
        cancelled = true;
        cleanup();
    };
};
