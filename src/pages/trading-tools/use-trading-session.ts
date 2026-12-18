import React from 'react';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { getConnectionText, normaliseMarkets, TChartMarket } from '@/pages/chart/chart-centre/chart-utils';

export type TTradingSession = {
    markets: TChartMarket[];
    markets_loading: boolean;
    is_connected: boolean;
    is_authorized: boolean;
    is_logged_in: boolean;
    balance: number;
    currency: string;
    loginid: string;
    connection: ReturnType<typeof getConnectionText>;
};

/**
 * Reads the existing stores and the existing active-symbol list.
 * It opens no new Deriv subscription.
 */
export const useTradingSession = (): TTradingSession => {
    const { connectionStatus, isAuthorized } = useApiBase();
    // The store is created after the first render. A page that opens before
    // the store exists must not crash; it shows the signed-out state until
    // the store is ready.
    const store = useStore();
    const client = store?.client;
    const [markets, setMarkets] = React.useState<TChartMarket[]>(() => normaliseMarkets(api_base.active_symbols));

    React.useEffect(() => {
        let cancelled = false;
        let poll: number | null = null;
        const sync = () => {
            if (cancelled) return;
            const next = normaliseMarkets(api_base.active_symbols);
            if (next.length) {
                setMarkets(next);
                if (poll !== null) {
                    window.clearInterval(poll);
                    poll = null;
                }
            }
        };
        sync();
        api_base.active_symbols_promise?.then(sync).catch(() => undefined);
        window.addEventListener('davies:active-symbols-updated', sync);
        // The market list can arrive after this view mounts (connection or
        // account switch). Poll cheaply until the first real list arrives.
        if (!normaliseMarkets(api_base.active_symbols).length) {
            poll = window.setInterval(sync, 1500);
        }
        return () => {
            cancelled = true;
            window.removeEventListener('davies:active-symbols-updated', sync);
            if (poll !== null) window.clearInterval(poll);
        };
    }, [connectionStatus]);

    const is_connected = connectionStatus === CONNECTION_STATUS.OPENED;
    const is_logged_in = !!client?.is_logged_in && !!client?.loginid;
    const balance = Number(client?.balance ?? 0);

    return {
        markets,
        markets_loading: markets.length === 0 && connectionStatus === CONNECTION_STATUS.UNKNOWN,
        is_connected,
        is_authorized: isAuthorized,
        is_logged_in,
        balance: Number.isFinite(balance) ? balance : 0,
        currency: client?.currency || 'USD',
        loginid: client?.loginid || '',
        connection: getConnectionText(connectionStatus),
    };
};

export const useValidationOptions = () => {
    const session = useTradingSession();
    return {
        is_connected: session.is_connected,
        is_logged_in: session.is_logged_in,
        balance: session.balance,
        currency: session.currency,
    };
};
