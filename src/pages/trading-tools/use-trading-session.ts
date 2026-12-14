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
    const { client } = useStore();
    const [markets, setMarkets] = React.useState<TChartMarket[]>(() => normaliseMarkets(api_base.active_symbols));

    React.useEffect(() => {
        let cancelled = false;
        const sync = () => {
            if (!cancelled) setMarkets(normaliseMarkets(api_base.active_symbols));
        };
        sync();
        api_base.active_symbols_promise?.then(sync).catch(() => undefined);
        return () => {
            cancelled = true;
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
