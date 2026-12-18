import React from 'react';
import { useStore } from '@/hooks/useStore';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import {
    closeSignalConfig,
    isRealAuthorized,
    openSignalConfig,
    startSignalExecution,
    stopSignalExecution,
    useSignalTradeStore,
} from './signal-direct-trade';
import type { TSignal } from './signal-engine';

/** Connect prediction cards to the shared execution engine and active Deriv account. */
export const useDirectSignalTrade = () => {
    const session = useTradingSession();
    const root_store = useStore();
    const client = root_store?.client;
    const store = useSignalTradeStore();

    const loginid = client?.loginid || session.loginid || '';
    const currency = String(client?.currency || session.currency || 'USD').toUpperCase();
    const balance = Number(client?.balance ?? session.balance ?? 0);
    // Use DEMO unless the account store explicitly reports a real account.
    const is_demo = client?.is_virtual !== false;

    const execute = React.useCallback(
        (signal: TSignal) => {
            void startSignalExecution(signal, {
                loginid,
                currency,
                balance,
                is_demo,
                is_connected: session.is_connected,
                is_logged_in: !!(session.is_logged_in && loginid),
                real_authorized: isRealAuthorized(loginid),
            });
        },
        [loginid, currency, balance, is_demo, session.is_connected, session.is_logged_in]
    );

    const configure = React.useCallback((signal: TSignal) => {
        openSignalConfig(signal);
    }, []);

    return {
        execute,
        configure,
        close_config: closeSignalConfig,
        config_signal: store.config_signal,
        stop: stopSignalExecution,
        running: store.trade.running,
        executing_signal_id: store.trade.signal_id,
        trade: store.trade,
    };
};
