import { api_base } from '@/external/bot-skeleton';

export type TLiveTick = {
    symbol: string;
    price: number;
    time: number;
    epoch: number;
    id?: string;
};

export type TLiveTickHandlers = {
    onTick: (tick: TLiveTick) => void;
    onError?: (symbol: string, message: string) => void;
    onSubscribed?: (symbol: string) => void;
};

type TApiLike = {
    send?: (request: Record<string, unknown>) => Promise<unknown> | unknown;
    forget?: (id: string) => Promise<unknown> | unknown;
    onMessage?: () => {
        subscribe: (callback: (message: unknown) => void) => { unsubscribe: () => void };
    };
};

type TResponseEnvelope = {
    data?: {
        msg_type?: string;
        tick?: { symbol?: string; quote?: unknown; epoch?: unknown; id?: string };
        error?: { message?: string; code?: string };
        echo_req?: { ticks?: string; symbol?: string };
        subscription?: { id?: string };
    };
};

/**
 * Subscribe to live ticks through the shared API socket. In Options mode that
 * socket is created by appId.js with createOptionsSocket from deriv-options.ts,
 * so all requests are adapted there. Each subscription is forgotten on cleanup.
 *
 * Use api.send({ ticks, subscribe: 1 }) instead of api.subscribe(). The latter
 * returns an RxJS Observable, not the first server response.
 */
export const subscribeToLiveTicks = (symbols: string[], handlers: TLiveTickHandlers): (() => void) => {
    const unique_symbols = Array.from(new Set(symbols.map(symbol => symbol.trim()).filter(Boolean)));
    const api = api_base.api as unknown as TApiLike | null;
    if (!unique_symbols.length) return () => undefined;

    if (!api || typeof api.onMessage !== 'function' || typeof api.send !== 'function') {
        unique_symbols.forEach(symbol => handlers.onError?.(symbol, 'Deriv is not connected.'));
        return () => undefined;
    }

    const wanted = new Set(unique_symbols);
    const subscription_ids: Record<string, string> = {};
    let cancelled = false;

    const forget = (id: string) => {
        if (!id) return;
        try {
            const result = typeof api.forget === 'function' ? api.forget(id) : api.send?.({ forget: id });
            if (result && typeof (result as Promise<unknown>).catch === 'function') {
                (result as Promise<unknown>).catch(() => undefined);
            }
        } catch {
            // The socket may already be closed.
        }
    };

    const listener = api.onMessage().subscribe(message => {
        const typed = message as TResponseEnvelope;
        const payload = typed?.data ?? (message as TResponseEnvelope['data']);
        if (!payload || typeof payload !== 'object') return;

        if (payload.msg_type === 'error') {
            const symbol = payload.echo_req?.ticks ?? payload.echo_req?.symbol;
            if (symbol && wanted.has(String(symbol))) {
                handlers.onError?.(String(symbol), payload.error?.message || 'The live tick subscription failed.');
            }
            return;
        }

        if (payload.msg_type !== 'tick' || !payload.tick?.symbol) return;
        const symbol = String(payload.tick.symbol);
        if (!wanted.has(symbol)) return;
        const price = Number(payload.tick.quote);
        if (!Number.isFinite(price)) return;
        const epoch = Number(payload.tick.epoch);
        const time = Number.isFinite(epoch) && epoch > 0 ? epoch : Math.floor(Date.now() / 1000);
        handlers.onTick({
            symbol,
            price,
            time,
            epoch: time,
            id: typeof payload.tick.id === 'string' ? payload.tick.id : undefined,
        });
    });

    unique_symbols.forEach(symbol => {
        try {
            const request = api.send?.({ ticks: symbol, subscribe: 1 });
            Promise.resolve(request)
                .then(response => {
                    const typed = response as {
                        error?: { message?: string };
                        subscription?: { id?: string };
                        tick?: { id?: string };
                    };
                    const id = typed?.subscription?.id ?? typed?.tick?.id;
                    if (cancelled) {
                        if (id) forget(id);
                        return;
                    }
                    if (typed?.error) {
                        handlers.onError?.(symbol, typed.error.message || 'The live tick subscription failed.');
                        return;
                    }
                    if (!id) {
                        handlers.onError?.(symbol, 'Deriv did not confirm the live tick subscription.');
                        return;
                    }
                    subscription_ids[symbol] = id;
                    handlers.onSubscribed?.(symbol);
                })
                .catch((error: { message?: string }) => {
                    if (!cancelled) handlers.onError?.(symbol, error?.message || 'The live tick subscription failed.');
                });
        } catch (error) {
            handlers.onError?.(symbol, (error as Error)?.message || 'The live tick subscription failed.');
        }
    });

    return () => {
        cancelled = true;
        listener.unsubscribe();
        Object.values(subscription_ids).forEach(id => forget(id));
    };
};
