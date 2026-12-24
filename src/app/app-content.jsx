import React, { Suspense, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { useLocation } from 'react-router-dom';
import { ToastContainer } from 'react-toastify';
import AuthLoadingWrapper from '@/components/auth-loading-wrapper';
import useLiveChat from '@/components/chat/useLiveChat';
import { BOT_RESTRICTED_COUNTRIES_LIST } from '@/components/layout/header/utils';
import ChunkLoader from '@/components/loader/chunk-loader';
import PWAInstallModal from '@/components/pwa-install-modal';
import { getUrlBase } from '@/components/shared';
import TncStatusUpdateModal from '@/components/tnc-status-update-modal';
import TransactionDetailsModal from '@/components/transaction-details';
import { api_base, ApiHelpers, ServerTime } from '@/external/bot-skeleton';
import { V2GetActiveToken } from '@/external/bot-skeleton/services/api/appId';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import useIntercom from '@/hooks/useIntercom';
import { useOfflineDetection } from '@/hooks/useOfflineDetection';
import { useStore } from '@/hooks/useStore';
import useThemeSwitcher from '@/hooks/useThemeSwitcher';
import useTrackjs from '@/hooks/useTrackjs';
import initDatadog from '@/utils/datadog';
import initHotjar from '@/utils/hotjar';
import { getOAuthConfig } from '@/utils/oauth-config';
import { setSmartChartsPublicPath } from '@deriv/deriv-charts';
import { ThemeProvider } from '@deriv-com/quill-ui';
import { localize } from '@deriv-com/translations';
import Audio from '../components/audio';
import BlocklyLoading from '../components/blockly-loading';
import BotStopped from '../components/bot-stopped';
import BotBuilder from '../pages/bot-builder';
import Main from '../pages/main';
import './app.scss';
import 'react-toastify/dist/ReactToastify.css';
import '../components/bot-notification/bot-notification.scss';

const KForcePage = React.lazy(() => import('../pages/k-force'));

// Maximum time the app waits for the Deriv connection before it shows the shell.
const INITIAL_LOADING_TIMEOUT = 10000;

const AppContent = observer(() => {
    const [is_api_initialized, setIsApiInitialized] = React.useState(false);
    const [is_loading, setIsLoading] = React.useState(true);
    // Start as false so the loader always shows a message. The value is corrected below.
    const [is_eu_error_loading, setIsEuErrorLoading] = React.useState(false);
    const [offline_timeout, setOfflineTimeout] = React.useState(null);
    // null | 'timeout' | 'error' — a timeout is NOT a successful connection.
    const [load_error, setLoadError] = React.useState(null);
    const loading_timeout_ref = React.useRef(null);
    const shell_timeout_ref = React.useRef(null);
    const initial_load_finished = React.useRef(false);
    const reconnect_attempted = React.useRef(false);
    const store = useStore();
    const { app, transactions, common, client } = store;
    const { showDigitalOptionsMaltainvestError } = app;
    const { is_dark_mode_on } = useThemeSwitcher();
    const { isOnline } = useOfflineDetection();

    const { recovered_transactions, recoverPendingContracts } = transactions;
    const is_subscribed_to_msg_listener = React.useRef(false);
    const msg_listener = React.useRef(null);
    const { connectionStatus } = useApiBase();
    const location = useLocation();
    const is_kforce_route = location.pathname === '/k-force' || location.pathname.startsWith('/k-force/');
    const { initTrackJS } = useTrackjs();

    initTrackJS(client.loginid);

    const livechat_client_information = {
        is_client_store_initialized: client?.is_logged_in ? !!client?.account_settings?.email : !!client,
        is_logged_in: client?.is_logged_in,
        loginid: client?.loginid,
        landing_company_shortcode: client?.landing_company_shortcode,
        currency: client?.currency,
        residence: client?.residence,
        email: client?.account_settings?.email,
        first_name: client?.account_settings?.first_name,
        last_name: client?.account_settings?.last_name,
    };

    useLiveChat(livechat_client_information);

    const token = V2GetActiveToken() ?? null;
    useIntercom(token);

    useEffect(() => {
        if (connectionStatus === CONNECTION_STATUS.OPENED) {
            setIsApiInitialized(true);
            common.setSocketOpened(true);
            // Clear offline timeout if connection is restored
            if (offline_timeout) {
                clearTimeout(offline_timeout);
                setOfflineTimeout(null);
            }
        } else if (connectionStatus !== CONNECTION_STATUS.OPENED) {
            common.setSocketOpened(false);
        }
    }, [common, connectionStatus, offline_timeout]);

    // Watchdog that runs even if the Deriv socket never opens.
    // Without it the spinner would stay forever when Deriv is unreachable.
    React.useEffect(() => {
        shell_timeout_ref.current = setTimeout(() => {
            shell_timeout_ref.current = null;
            if (!initial_load_finished.current) {
                console.log('[Timeout] No Deriv connection, showing the app shell');
                finishLoading('timeout');
            }
        }, INITIAL_LOADING_TIMEOUT);

        return () => {
            if (shell_timeout_ref.current) {
                clearTimeout(shell_timeout_ref.current);
                shell_timeout_ref.current = null;
            }
            if (loading_timeout_ref.current) {
                clearTimeout(loading_timeout_ref.current);
                loading_timeout_ref.current = null;
            }
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    // Try to reconnect when the network comes back. No full page refresh is needed.
    React.useEffect(() => {
        const handleOnline = () => {
            console.log('[Network] Connection available again, reconnecting to Deriv...');
            reconnect_attempted.current = false;
            if (connectionStatus !== CONNECTION_STATUS.OPENED) {
                try {
                    api_base.init(true)?.catch?.(error => {
                        console.error('[Network] Reconnect failed:', error);
                    });
                } catch (error) {
                    console.error('[Network] Reconnect failed:', error);
                }
            }
        };

        window.addEventListener('online', handleOnline);

        return () => {
            window.removeEventListener('online', handleOnline);
        };
    }, [connectionStatus]);

    // Handle offline scenarios - don't wait indefinitely for API
    useEffect(() => {
        if (!isOnline && is_loading) {
            console.log('[Offline] Detected offline state, setting timeout to show dashboard');
            const timeout = setTimeout(() => {
                console.log('[Offline] Timeout reached, showing dashboard in offline mode');
                setIsLoading(false);
                setIsApiInitialized(true);
                // Initialize basic stores for offline mode
                if (!app.dbot_store) {
                    init();
                }
            }, 3000); // Wait 3 seconds for potential connection, then show dashboard

            setOfflineTimeout(timeout);
        } else if (isOnline && offline_timeout) {
            // Clear timeout if we come back online
            clearTimeout(offline_timeout);
            setOfflineTimeout(null);
        }

        return () => {
            if (offline_timeout) {
                clearTimeout(offline_timeout);
            }
        };
    }, [isOnline, is_loading, offline_timeout, app.dbot_store]);

    const { current_language } = common;
    const html = document.documentElement;
    React.useEffect(() => {
        html?.setAttribute('lang', current_language.toLowerCase());
        html?.setAttribute('dir', current_language.toLowerCase() === 'ar' ? 'rtl' : 'ltr');
    }, [current_language, html]);

    // Check for EU client error early
    const is_eu_country = client?.is_eu_country;
    const clients_logged_out_country_code = client?.clients_country;
    const clients_logged_in_country_code = client?.account_settings?.country_code;
    const is_client_logged_in = client?.is_logged_in;

    useEffect(() => {
        const bot_restricted_countries = BOT_RESTRICTED_COUNTRIES_LIST();

        if (!client.is_logged_in) {
            // For logged out users
            if (clients_logged_out_country_code) {
                const is_restricted = !!bot_restricted_countries[clients_logged_out_country_code];
                setIsEuErrorLoading(client.is_eu_country && is_restricted);
            }
        } else {
            // For logged in users
            if (clients_logged_in_country_code) {
                const is_restricted = !!bot_restricted_countries[clients_logged_in_country_code];
                setIsEuErrorLoading(is_restricted);
            }
        }
    }, [is_eu_country, clients_logged_out_country_code, clients_logged_in_country_code, is_client_logged_in]);

    const handleMessage = React.useCallback(
        ({ data }) => {
            if (data?.msg_type === 'proposal_open_contract' && !data?.error) {
                const { proposal_open_contract } = data;
                if (
                    proposal_open_contract?.status !== 'open' &&
                    !recovered_transactions?.includes(proposal_open_contract?.contract_id)
                ) {
                    recoverPendingContracts(proposal_open_contract);
                }
            }
        },
        [recovered_transactions, recoverPendingContracts]
    );

    React.useEffect(() => {
        setSmartChartsPublicPath(getUrlBase('/js/smartcharts/'));
    }, []);

    React.useEffect(() => {
        // Check if api is initialized and then subscribe to the api messages
        // Also we should only subscribe to the messages once user is logged in
        // And is not already subscribed to the messages
        if (!is_subscribed_to_msg_listener.current && client.is_logged_in && is_api_initialized && api_base?.api) {
            is_subscribed_to_msg_listener.current = true;
            msg_listener.current = api_base.api.onMessage()?.subscribe(handleMessage);
        }
        return () => {
            if (is_subscribed_to_msg_listener.current && msg_listener.current) {
                is_subscribed_to_msg_listener.current = false;
                msg_listener.current.unsubscribe?.();
            }
        };
    }, [is_api_initialized, client.is_logged_in, client.loginid, handleMessage, connectionStatus]);

    React.useEffect(() => {
        showDigitalOptionsMaltainvestError(client, common);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [client.is_options_blocked, client.account_settings?.country_code, client.clients_country]);

    const init = () => {
        ServerTime.init(common);
        app.setDBotEngineStores();
        ApiHelpers.setInstance(app.api_helpers_store);
        import('@/utils/gtm').then(({ default: GTM }) => {
            GTM.init(store);
        });
    };

    /**
     * Stops the loader and shows the app shell.
     * A timeout or an error only opens the shell; it does not mark the Deriv connection as open.
     */
    const finishLoading = (status = 'ok') => {
        if (loading_timeout_ref.current) {
            clearTimeout(loading_timeout_ref.current);
            loading_timeout_ref.current = null;
        }
        if (shell_timeout_ref.current) {
            clearTimeout(shell_timeout_ref.current);
            shell_timeout_ref.current = null;
        }
        if (status !== 'ok' && !app.dbot_store) {
            // Build the engine stores so the shell works without a connection.
            try {
                init();
            } catch (error) {
                console.error('[Timeout] Could not initialize engine stores:', error);
            }
        }
        initial_load_finished.current = true;
        setLoadError(status === 'ok' ? null : status);
        setIsLoading(false);
    };

    const changeActiveSymbolLoadingState = () => {
        init();

        // Watchdog for both initialization paths: never keep the spinner forever.
        if (loading_timeout_ref.current) {
            clearTimeout(loading_timeout_ref.current);
        }
        loading_timeout_ref.current = setTimeout(() => {
            loading_timeout_ref.current = null;
            if (!initial_load_finished.current) {
                console.log('[Timeout] Deriv did not answer in time, showing the app shell');
                finishLoading('timeout');
            }
        }, INITIAL_LOADING_TIMEOUT);

        const retrieveActiveSymbols = () => {
            const { active_symbols } = ApiHelpers.instance;

            // Handle offline scenario
            if (!isOnline) {
                console.log('[Offline] Skipping active symbols retrieval, showing dashboard');
                finishLoading('ok');
                return;
            }

            active_symbols
                .retrieveActiveSymbols(true)
                .then(() => {
                    finishLoading('ok');
                })
                .catch(error => {
                    console.error('[API] Failed to retrieve active symbols:', error);
                    // Don't stay in loading state if API fails
                    finishLoading('error');
                });
        };

        if (ApiHelpers?.instance?.active_symbols) {
            retrieveActiveSymbols();
        } else {
            // This is a workaround to fix the issue where the active symbols are not loaded immediately
            // when the API is initialized. Should be replaced with RxJS pubsub
            const intervalId = setInterval(() => {
                if (ApiHelpers?.instance?.active_symbols) {
                    clearInterval(intervalId);
                    retrieveActiveSymbols();
                } else if (!isOnline) {
                    // If offline, don't wait indefinitely
                    clearInterval(intervalId);
                    console.log('[Offline] Stopping active symbols wait, showing dashboard');
                    finishLoading('ok');
                }
            }, 1000);

            // Backstop. The watchdog above normally fires first.
            setTimeout(() => {
                clearInterval(intervalId);
                if (!initial_load_finished.current) {
                    console.log('[Timeout] Active symbols loading timeout, showing dashboard');
                    finishLoading('timeout');
                }
            }, INITIAL_LOADING_TIMEOUT);
        }
    };

    React.useEffect(() => {
        if (is_api_initialized) {
            init();
            if (!initial_load_finished.current) {
                setIsLoading(true);
            }
            if (!client.is_logged_in || !getOAuthConfig().is_legacy_app) {
                changeActiveSymbolLoadingState();
            }
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [is_api_initialized]);

    // use is_landing_company_loaded to know got details of accounts to identify should show an error or not
    React.useEffect(() => {
        // The new Options API does not send landing_company data, so a signed-in
        // Options session must still load the active symbols for the Bot Builder.
        const options_ready = !getOAuthConfig().is_legacy_app && client.is_logged_in;
        if (is_api_initialized && (options_ready || (client.is_logged_in && client.is_landing_company_loaded))) {
            if (!initial_load_finished.current) {
                setIsLoading(true);
            }
            changeActiveSymbolLoadingState();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [client.is_landing_company_loaded, is_api_initialized, client.loginid, client.is_logged_in]);

    useEffect(() => {
        initDatadog(true);
        if (client) {
            initHotjar(client);
        }
    }, []);

    if (common?.error) return null;

    // Show loading message based on online/offline state
    const getLoadingMessage = () => {
        if (!isOnline) return localize('Loading offline dashboard...');
        return localize('Connecting to Deriv...');
    };

    // Status text shown above the tabs while the connection is not open.
    const getConnectionMessage = () => {
        if (!isOnline) return localize('You are offline. The app runs in limited mode. Reconnecting...');
        if (load_error === 'timeout') {
            return localize('Could not connect to Deriv in time. The app runs in limited mode. Reconnecting...');
        }
        if (load_error === 'error') {
            return localize('Deriv connection failed. The app runs in limited mode. Reconnecting...');
        }
        if (connectionStatus === CONNECTION_STATUS.CLOSED) {
            return localize('Connection to Deriv lost. Reconnecting...');
        }
        return localize('Connecting to Deriv...');
    };

    const is_connected = connectionStatus === CONNECTION_STATUS.OPENED;

    const renderShell = () => (
        <AuthLoadingWrapper>
            <ThemeProvider theme={is_dark_mode_on ? 'dark' : 'light'}>
                <BlocklyLoading />
                <div
                    className={is_kforce_route ? 'bot-dashboard bot kforce-route' : 'bot-dashboard bot'}
                    data-testid='dt_bot_dashboard'
                >
                    {!is_connected && (
                        <div className='app-connection-status' role='status' aria-live='polite'>
                            {getConnectionMessage()}
                        </div>
                    )}
                    {/* <PWAInstallModalTest /> */}
                    <Audio />
                    {is_kforce_route ? (
                        <>
                            {/* The real Bot Builder stays mounted and loaded off-screen.
                                K-FORCE starts its Run Bot process and reads its signals. */}
                            <div className='kforce-builder-host' aria-hidden='true'>
                                <BotBuilder />
                            </div>
                            <Suspense fallback={<ChunkLoader message={localize('Loading K-FORCE...')} />}>
                                <KForcePage />
                            </Suspense>
                        </>
                    ) : (
                        <>
                            <Main />
                            <BotBuilder />
                        </>
                    )}
                    <BotStopped />
                    <TransactionDetailsModal />
                    <PWAInstallModal />
                    <ToastContainer limit={3} draggable={false} />
                    <TncStatusUpdateModal />
                </div>
            </ThemeProvider>
        </AuthLoadingWrapper>
    );

    // Skip loading entirely when offline - show dashboard directly
    if (!isOnline) {
        return renderShell();
    }

    return is_loading ? <ChunkLoader message={getLoadingMessage()} /> : renderShell();
});

export default AppContent;
