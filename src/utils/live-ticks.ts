import { api_base } from '@/external/bot-skeleton';
import { recordReconnect } from '@/utils/execution-mode';

export type TLiveTick = {
    symbol: string;
    price: number;
    time: number;
    epoch: number;
    id?: string;
    /** Local wall-clock time when the socket message arrived. */
    received_at: number;
    /** Local monotonic time when the socket message arrived (performance.now()). */
    received_perf: number;
};

export type TLiveTickStatus = 'connecting' | 'live' | 'reconnecting' | 'disconnected';

export type TLiveTickHandlers = {
    onTick: (tick: TLiveTick) => void;
    onError?: (symbol: string, message: string) => void;
    onSubscribed?: (symbol: string) => void;
    onStatus?: (symbol: string, status: TLiveTickStatus) => void;
};

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void };
    };
    connection?: {
        readyState?: number;
        addEventListener?: (event: string, callback: () => void) => void;
        removeEventListener?: (event: string, callback: () => void) => void;
    };
};

type TResponseEnvelope = {
    data?: {
        msg_type?: string;
        tick?: { symbol?: string; quote?: unknown; epoch?: unknown; id?: string };
        error?: { message?: string; code?: string };
        echo_req?: { ticks?: string; symbol?: string; underlying_symbol?: string };
        subscription?: { id?: string };
    };
};

type TSubscription = {
    symbol: string;
    listeners: Set<TLiveTickHandlers>;
    status: TLiveTickStatus;
    api: TApiLike | null;
    id: string | null;
    attempt: number;
    pending: boolean;
    request_seq: number;
    retry_timer: number | null;
    ack_timer: number | null;
    started: boolean;
    recovering: boolean;
    last_tick_at: number;
};

const subscriptions = new Map<string, TSubscription>();
let bound_api: TApiLike | null = null;
let bound_observer: { unsubscribe: () => void } | null = null;
let bound_close: (() => void) | null = null;
let bound_open: (() => void) | null = null;
let health_timer: number | null = null;

const ACK_TIMEOUT_MS = 6000;
const HEALTH_INTERVAL_MS = 1500;
const RETRY_BASE_MS = 300;
const RETRY_MAX_MS = 8000;

const perfNow = (): number =>
    typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now();

const emitStatus = (sub: TSubscription) => {
    sub.listeners.forEach(handler => handler.onStatus?.(sub.symbol, sub.status));
};

const setStatus = (sub: TSubscription, status: TLiveTickStatus) => {
    if (sub.status === status) return;
    sub.status = status;
    emitStatus(sub);
};

const forgetOn = (api: TApiLike | null, id: string | null) => {
    if (!api || !id) return;
    try {
        const result = typeof api.forget === 'function' ? api.forget(id) : api.send?.({ forget: id });
        if (result && typeof (result as Promise<unknown>).catch === 'function') {
            (result as Promise<unknown>).catch(() => undefined);
        }
    } catch {
        // The socket may already be closed.
    }
};

const clearTimers = (sub: TSubscription) => {
    if (sub.retry_timer !== null) {
        window.clearTimeout(sub.retry_timer);
        sub.retry_timer = null;
    }
    if (sub.ack_timer !== null) {
        window.clearTimeout(sub.ack_timer);
        sub.ack_timer = null;
    }
};

const stopHealthTimerIfIdle = () => {
    if (subscriptions.size === 0 && health_timer !== null) {
        window.clearInterval(health_timer);
        health_timer = null;
    }
};

const markSocketLost = (api: TApiLike) => {
    subscriptions.forEach(sub => {
        if (!sub.listeners.size) return;
        if (sub.api && sub.api !== api) return;
        if (sub.status !== 'live' && !sub.id) return;
        sub.recovering = true;
        sub.id = null;
        sub.api = null;
        sub.pending = false;
        sub.request_seq += 1;
        clearTimers(sub);
        setStatus(sub, 'reconnecting');
        scheduleRetry(sub);
    });
};

const ensureHealthTimer = () => {
    if (health_timer !== null) return;
    health_timer = window.setInterval(() => {
        const current_api = api_base.api as unknown as TApiLike | null;
        const ready_state = current_api?.connection?.readyState;
        const socket_closed = !current_api || (typeof ready_state === 'number' && ready_state !== 1);

        subscriptions.forEach(sub => {
            if (!sub.listeners.size) return;
            // A stream that delivered a tick in the last few seconds is healthy,
            // even when the shared socket object was replaced. Do not show
            // RECONNECTING over a live feed.
            const fresh = sub.last_tick_at > 0 && Date.now() - sub.last_tick_at < 8000;
            if (sub.status === 'live' && !fresh && (sub.api !== current_api || socket_closed)) {
                sub.recovering = true;
                sub.id = null;
                sub.api = null;
                sub.pending = false;
                sub.request_seq += 1;
                clearTimers(sub);
                setStatus(sub, 'reconnecting');
                scheduleRetry(sub);
                return;
            }
            if (!socket_closed && sub.status !== 'live' && !sub.pending && sub.retry_timer === null) {
                startSubscription(sub);
            }
        });
    }, HEALTH_INTERVAL_MS);
};

const handleMessage = (api: TApiLike, message: unknown) => {
    const received_at = Date.now();
    const received_perf = perfNow();
    const typed = message as TResponseEnvelope;
    const payload = typed?.data ?? (message as TResponseEnvelope['data']);
    if (!payload || typeof payload !== 'object') return;
    // A late message from a socket that has already closed must not look live.
    const ready_state = api.connection?.readyState;
    if (typeof ready_state === 'number' && ready_state !== 1) return;

    if (payload.msg_type === 'error') {
        const symbol = String(
            payload.echo_req?.ticks ?? payload.echo_req?.symbol ?? payload.echo_req?.underlying_symbol ?? ''
        );
        if (!symbol) return;
        const sub = subscriptions.get(symbol);
        if (!sub || sub.api !== api) return;
        failSubscription(sub, api, payload.error?.message || 'The live tick subscription failed.');
        return;
    }

    if (payload.msg_type !== 'tick' || !payload.tick?.symbol) return;
    const symbol = String(payload.tick.symbol);
    const sub = subscriptions.get(symbol);
    if (!sub || (sub.api && sub.api !== api)) return;
    const price = Number(payload.tick.quote);
    if (!Number.isFinite(price)) return;
    // A real tick proves the stream works. Adopt the socket and subscription
    // id that the tick carries (tick.id is the subscription id), so one late
    // acknowledgement can never leave the UI on RECONNECTING.
    const tick_subscription_id = typeof payload.tick.id === 'string' && payload.tick.id ? payload.tick.id : null;
    sub.api = api;
    sub.last_tick_at = received_at;
    if (!sub.id && tick_subscription_id) sub.id = tick_subscription_id;
    if (sub.pending) {
        sub.pending = false;
        if (sub.ack_timer !== null) {
            window.clearTimeout(sub.ack_timer);
            sub.ack_timer = null;
        }
    }
    sub.recovering = false;
    if (sub.status !== 'live') setStatus(sub, 'live');
    sub.attempt = 0;

    const epoch = Number(payload.tick.epoch);
    const time = Number.isFinite(epoch) && epoch > 0 ? epoch : Math.floor(received_at / 1000);
    const tick: TLiveTick = {
        symbol,
        price,
        time,
        epoch: time,
        id: typeof payload.tick.id === 'string' ? payload.tick.id : undefined,
        received_at,
        received_perf,
    };
    sub.listeners.forEach(handler => handler.onTick(tick));
};

const unbindSocketListener = () => {
    try {
        bound_observer?.unsubscribe();
    } catch {
        // The socket may already be closed.
    }
    try {
        if (bound_api && bound_close) bound_api.connection?.removeEventListener?.('close', bound_close);
        if (bound_api && bound_open) bound_api.connection?.removeEventListener?.('open', bound_open);
    } catch {
        // Ignore a closed socket.
    }
    bound_observer = null;
    bound_close = null;
    bound_open = null;
    bound_api = null;
};

const ensureSocketListener = (api: TApiLike) => {
    if (bound_api === api && bound_observer) return;
    unbindSocketListener();
    if (typeof api.onMessage !== 'function') return;
    bound_api = api;
    bound_observer = api.onMessage().subscribe(message => handleMessage(api, message));
    if (typeof api.connection?.addEventListener === 'function') {
        bound_close = () => markSocketLost(api);
        bound_open = () => {
            subscriptions.forEach(sub => {
                if (!sub.listeners.size) return;
                if (!sub.pending && (sub.status !== 'live' || !sub.id)) {
                    if (sub.retry_timer !== null) {
                        window.clearTimeout(sub.retry_timer);
                        sub.retry_timer = null;
                    }
                    startSubscription(sub);
                }
            });
        };
        api.connection.addEventListener('close', bound_close);
        api.connection.addEventListener('open', bound_open);
    }
};

const scheduleRetry = (sub: TSubscription) => {
    if (!sub.listeners.size || sub.retry_timer !== null) return;
    sub.attempt += 1;
    const delay = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.min(sub.attempt - 1, 3));
    if (sub.attempt >= 5) setStatus(sub, 'disconnected');
    sub.retry_timer = window.setTimeout(() => {
        sub.retry_timer = null;
        if (!sub.listeners.size) return;
        startSubscription(sub);
    }, delay);
};

const failSubscription = (sub: TSubscription, api: TApiLike | null, message: string) => {
    sub.recovering = true;
    if (sub.ack_timer !== null) {
        window.clearTimeout(sub.ack_timer);
        sub.ack_timer = null;
    }
    sub.pending = false;
    sub.id = null;
    sub.request_seq += 1;
    if (sub.api === api) sub.api = null;
    setStatus(sub, sub.attempt >= 5 ? 'disconnected' : 'reconnecting');
    sub.listeners.forEach(handler => handler.onError?.(sub.symbol, message));
    scheduleRetry(sub);
};

const startSubscription = (sub: TSubscription) => {
    if (!sub.listeners.size) return;
    const api = api_base.api as unknown as TApiLike | null;
    if (!api || typeof api.send !== 'function' || typeof api.onMessage !== 'function') {
        setStatus(sub, 'reconnecting');
        scheduleRetry(sub);
        return;
    }
    const ready_state = api.connection?.readyState;
    if (typeof ready_state === 'number' && ready_state !== 1) {
        setStatus(sub, 'reconnecting');
        scheduleRetry(sub);
        return;
    }

    if (sub.id && sub.api === api) {
        setStatus(sub, 'live');
        sub.listeners.forEach(handler => handler.onSubscribed?.(sub.symbol));
        return;
    }

    ensureSocketListener(api);
    sub.api = api;
    sub.pending = true;
    sub.request_seq += 1;
    const token = sub.request_seq;
    setStatus(
        sub,
        sub.attempt >= 5
            ? 'disconnected'
            : sub.attempt > 0 || sub.status === 'disconnected' || sub.recovering
              ? 'reconnecting'
              : 'connecting'
    );

    if (sub.ack_timer !== null) window.clearTimeout(sub.ack_timer);
    sub.ack_timer = window.setTimeout(() => {
        if (sub.request_seq === token && sub.pending) {
            failSubscription(sub, api, 'Deriv did not confirm the live tick subscription.');
        }
    }, ACK_TIMEOUT_MS);

    try {
        const request = api.send({ ticks: sub.symbol, subscribe: 1 });
        Promise.resolve(request)
            .then(response => {
                const typed = response as {
                    error?: { message?: string };
                    subscription?: { id?: string };
                    tick?: { id?: string };
                };
                const id = typed?.subscription?.id ?? typed?.tick?.id ?? null;
                if (token !== sub.request_seq || !sub.listeners.size) {
                    if (id) forgetOn(api, id);
                    return;
                }
                if (sub.ack_timer !== null) {
                    window.clearTimeout(sub.ack_timer);
                    sub.ack_timer = null;
                }
                sub.pending = false;
                if (typed?.error) {
                    failSubscription(sub, api, typed.error.message || 'The live tick subscription failed.');
                    return;
                }
                if (!id) {
                    failSubscription(sub, api, 'Deriv did not confirm the live tick subscription.');
                    return;
                }
                const was_recovering = sub.recovering;
                sub.id = id;
                sub.attempt = 0;
                sub.recovering = false;
                if (was_recovering) recordReconnect();
                setStatus(sub, 'live');
                sub.listeners.forEach(handler => handler.onSubscribed?.(sub.symbol));
            })
            .catch((error: { message?: string }) => {
                if (token !== sub.request_seq) return;
                failSubscription(sub, api, error?.message || 'The live tick subscription failed.');
            });
    } catch (error) {
        failSubscription(sub, api, (error as Error)?.message || 'The live tick subscription failed.');
    }
};

const disposeSubscription = (sub: TSubscription) => {
    clearTimers(sub);
    sub.request_seq += 1;
    const api = sub.api;
    const id = sub.id;
    sub.id = null;
    sub.api = null;
    forgetOn(api, id);
    subscriptions.delete(sub.symbol);
    stopHealthTimerIfIdle();
    if (subscriptions.size === 0) unbindSocketListener();
};

/**
 * Subscribe to live ticks through the shared API socket. In Options mode that
 * socket is created by appId.js with createOptionsSocket from deriv-options.ts,
 * so all requests are adapted there.
 *
 * The manager keeps one server subscription per symbol. Multiple views share
 * it. It reacts to socket close and open events at once, retries failures with
 * a short backoff, records each recovery, and forgets the server subscription
 * when the last listener leaves.
 */
export const subscribeToLiveTicks = (symbols: string[], handlers: TLiveTickHandlers): (() => void) => {
    const unique_symbols = Array.from(new Set(symbols.map(symbol => symbol.trim()).filter(Boolean)));
    if (!unique_symbols.length) return () => undefined;

    const attached: TSubscription[] = [];

    unique_symbols.forEach(symbol => {
        let sub = subscriptions.get(symbol);
        if (!sub) {
            sub = {
                symbol,
                listeners: new Set(),
                status: 'connecting',
                api: null,
                id: null,
                attempt: 0,
                pending: false,
                request_seq: 0,
                retry_timer: null,
                ack_timer: null,
                started: false,
                recovering: false,
                last_tick_at: 0,
            };
            subscriptions.set(symbol, sub);
        }
        sub.listeners.add(handlers);
        attached.push(sub);

        if (sub.status === 'live' && sub.id) {
            window.setTimeout(() => {
                if (!sub || !sub.listeners.has(handlers)) return;
                handlers.onStatus?.(symbol, 'live');
                handlers.onSubscribed?.(symbol);
            }, 0);
        } else {
            handlers.onStatus?.(symbol, sub.status);
        }
    });

    ensureHealthTimer();
    attached.forEach(sub => {
        if (!sub.started) {
            sub.started = true;
            startSubscription(sub);
        } else if (!sub.pending && sub.status !== 'live' && sub.retry_timer === null) {
            startSubscription(sub);
        }
    });

    let cleaned = false;
    return () => {
        if (cleaned) return;
        cleaned = true;
        attached.forEach(sub => {
            sub.listeners.delete(handlers);
            if (!sub.listeners.size) disposeSubscription(sub);
        });
    };
};
