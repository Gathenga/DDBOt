import Cookies from 'js-cookie';
import CommonStore from '@/stores/common-store';
import { TAuthData } from '@/types/api-types';
import { clearAuthData } from '@/utils/auth-utils';
import { clearOAuthSession, getOAuthSession, setActiveOAuthAccount } from '@/utils/deriv-oauth';
import {
    buildOAuthAllAccountsBalance,
    buildOAuthAuthData,
    buildOAuthClientAccounts,
    DERIV_OPTIONS_HEARTBEAT_MS,
    DERIV_OPTIONS_WS_PUBLIC,
    DerivSessionExpiredError,
    requestOtpUrl,
} from '@/utils/deriv-options';
import { getOAuthConfig } from '@/utils/oauth-config';
import { observer as globalObserver } from '../../utils/observer';
import { doUntilDone, socket_state } from '../tradeEngine/utils/helpers';
import {
    CONNECTION_STATUS,
    setAccountList,
    setAuthData,
    setConnectionStatus,
    setIsAuthorized,
    setIsAuthorizing,
} from './observables/connection-status-stream';
import ApiHelpers from './api-helpers';
import {
    generateDerivApiInstance,
    generateOptionsApiInstance,
    V2GetActiveClientId,
    V2GetActiveToken,
} from './appId';
import chart_api from './chart-api';

type CurrentSubscription = {
    id: string;
    unsubscribe: () => void;
};

type SubscriptionPromise = Promise<{
    subscription: CurrentSubscription;
}>;

type TApiBaseApi = {
    connection: {
        readyState: keyof typeof socket_state;
        addEventListener: (event: string, callback: () => void) => void;
        removeEventListener: (event: string, callback: () => void) => void;
    };
    send: (data: unknown) => void;
    disconnect: () => void;
    authorize: (token: string) => Promise<{ authorize: TAuthData; error: unknown }>;
    getSelfExclusion: () => Promise<unknown>;
    onMessage: () => {
        subscribe: (callback: (message: unknown) => void) => {
            unsubscribe: () => void;
        };
    };
} & ReturnType<typeof generateDerivApiInstance>;

class APIBase {
    api: TApiBaseApi | null = null;
    token: string = '';
    account_id: string = '';
    pip_sizes = {};
    account_info = {};
    is_running = false;
    subscriptions: CurrentSubscription[] = [];
    time_interval: ReturnType<typeof setInterval> | null = null;
    has_active_symbols = false;
    is_stopping = false;
    active_symbols: Array<{ symbol: string; pip: string; [key: string]: unknown }> = [];
    current_auth_subscriptions: SubscriptionPromise[] = [];
    is_authorized = false;
    active_symbols_promise: Promise<unknown> | null = null;
    common_store: CommonStore | undefined;
    landing_company: string | null = null;

    // State for the new Deriv Options API connection (OAuth app ids).
    options_account_id = '';
    options_manual_close = false;
    options_heartbeat: ReturnType<typeof setInterval> | null = null;
    options_reconnect_timer: ReturnType<typeof setTimeout> | null = null;
    options_reconnect_attempts = 0;
    options_onsocketopen: (() => void) | null = null;
    options_onsocketclose: (() => void) | null = null;
    options_status_message = '';
    online_listeners_added = false;

    /** True when the configured Deriv application uses the new OAuth API. */
    isOptionsMode() {
        return !getOAuthConfig().is_legacy_app;
    }

    unsubscribeAllSubscriptions = () => {
        this.current_auth_subscriptions?.forEach(subscription_promise => {
            subscription_promise.then(({ subscription }) => {
                if (subscription?.id) {
                    this.api?.send({
                        forget: subscription.id,
                    });
                }
            });
        });
        this.current_auth_subscriptions = [];
    };

    onsocketopen() {
        setConnectionStatus(CONNECTION_STATUS.OPENED);
    }

    onsocketclose() {
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
        this.reconnectIfNotConnected();
    }

    async init(force_create_connection = false) {
        this.toggleRunButton(true);

        if (this.isOptionsMode()) {
            await this.initOptionsConnection(force_create_connection);
            return;
        }

        if (this.api) {
            this.unsubscribeAllSubscriptions();
        }

        if (!this.api || this.api?.connection.readyState !== 1 || force_create_connection) {
            if (this.api?.connection) {
                ApiHelpers.disposeInstance();
                setConnectionStatus(CONNECTION_STATUS.CLOSED);
                this.api.disconnect();
                this.api.connection.removeEventListener('open', this.onsocketopen.bind(this));
                this.api.connection.removeEventListener('close', this.onsocketclose.bind(this));
            }

            this.api = generateDerivApiInstance();
            this.api?.connection.addEventListener('open', this.onsocketopen.bind(this));
            this.api?.connection.addEventListener('close', this.onsocketclose.bind(this));
        }

        if (!this.has_active_symbols && !V2GetActiveToken()) {
            this.active_symbols_promise = this.getActiveSymbols();
        }

        this.initEventListeners();

        if (this.time_interval) clearInterval(this.time_interval);
        this.time_interval = null;

        if (V2GetActiveToken()) {
            setIsAuthorizing(true);
            await this.authorizeAndSubscribe();
        }

        chart_api.init(force_create_connection);
    }

    // ---------------------------------------------------------------------
    // New Deriv Options API connection (OAuth 2.0 sessions)
    // ---------------------------------------------------------------------

    async initOptionsConnection(force_create_connection = false) {
        const session = getOAuthSession();
        const target_account = session?.active_account_id ?? '';
        const connection = this.api?.connection;

        // Reuse an open connection for the same account. This prevents
        // duplicate sockets and duplicate subscriptions.
        if (
            !force_create_connection &&
            this.api &&
            connection &&
            connection.readyState === 1 &&
            this.options_account_id === target_account &&
            this.options_status_message === ''
        ) {
            if (session && target_account) this.applyOAuthAccount(session);
            if (!this.has_active_symbols && !this.active_symbols_promise) {
                this.active_symbols_promise = this.getActiveSymbols();
            }
            this.toggleRunButton(false);
            chart_api.attach(this.api);
            return;
        }

        this.teardownOptionsConnection(true);
        this.options_status_message = '';
        this.options_manual_close = false;

        let ws_url = DERIV_OPTIONS_WS_PUBLIC;
        if (session && target_account) {
            setIsAuthorizing(true);
            try {
                ws_url = await requestOtpUrl({
                    account_id: target_account,
                    access_token: session.access_token,
                });
            } catch (error) {
                setIsAuthorizing(false);
                if (error instanceof DerivSessionExpiredError) {
                    this.handleOAuthSessionExpired();
                } else {
                    this.options_status_message =
                        error instanceof Error ? error.message : 'Deriv is not connected.';
                    setConnectionStatus(CONNECTION_STATUS.CLOSED);
                    this.scheduleOptionsReconnect();
                }
                this.toggleRunButton(false);
                return;
            }
        }

        // Fresh connection: load the symbol list again for this account.
        this.has_active_symbols = false;
        this.active_symbols = [];
        this.pip_sizes = {};

        let api: TApiBaseApi;
        try {
            api = generateOptionsApiInstance(ws_url) as unknown as TApiBaseApi;
        } catch {
            setIsAuthorizing(false);
            this.options_status_message = 'The app could not start the Deriv connection.';
            setConnectionStatus(CONNECTION_STATUS.CLOSED);
            this.scheduleOptionsReconnect();
            return;
        }

        this.api = api;
        this.options_account_id = target_account;
        this.account_id = target_account;
        this.token = '';
        this.is_authorized = false;
        setIsAuthorized(false);
        if (target_account) {
            setAccountList([]);
            setAuthData(null);
        }

        this.options_onsocketopen = () => {
            this.options_reconnect_attempts = 0;
            setConnectionStatus(CONNECTION_STATUS.OPENED);
            this.startOptionsHeartbeat();
        };
        this.options_onsocketclose = () => {
            this.stopOptionsHeartbeat();
            setConnectionStatus(CONNECTION_STATUS.CLOSED);
            setIsAuthorized(false);
            this.is_authorized = false;
            if (!this.options_manual_close) {
                this.scheduleOptionsReconnect();
            }
        };
        api.connection.addEventListener('open', this.options_onsocketopen);
        api.connection.addEventListener('close', this.options_onsocketclose);

        this.initEventListeners();
        chart_api.attach(api);

        const is_open = await this.waitForOptionsOpen(api);
        if (!is_open || this.api !== api) {
            if (this.api === api && !this.options_manual_close) {
                this.options_status_message = 'Deriv did not open the connection. Trying again.';
                this.teardownOptionsConnection(true);
                this.options_manual_close = false;
                this.scheduleOptionsReconnect();
            }
            setIsAuthorizing(false);
            this.toggleRunButton(false);
            return;
        }

        if (session && target_account) {
            this.applyOAuthAccount(session);
            setIsAuthorizing(false);
        }

        // Load the market list on every fresh connection. This runs in
        // parallel with the account streams: a slow stream, a failed stream or
        // a stream that retries must never hold back the market list.
        if (!this.has_active_symbols || !this.active_symbols.length) {
            this.active_symbols_promise = this.getActiveSymbols();
        }
        if (session && target_account) {
            this.subscribe().catch(() => undefined);
        }
        this.toggleRunButton(false);
        chart_api.attach(api);
    }

    waitForOptionsOpen(api: TApiBaseApi): Promise<boolean> {
        if (api.connection.readyState === 1) return Promise.resolve(true);
        return new Promise(resolve => {
            let settled = false;
            const finish = (ok: boolean) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                api.connection.removeEventListener('open', on_open);
                api.connection.removeEventListener('close', on_close);
                resolve(ok);
            };
            const on_open = () => finish(true);
            const on_close = () => finish(false);
            const timer = setTimeout(() => finish(false), 15000);
            api.connection.addEventListener('open', on_open);
            api.connection.addEventListener('close', on_close);
        });
    }

    startOptionsHeartbeat() {
        this.stopOptionsHeartbeat();
        this.options_heartbeat = setInterval(() => {
            if (this.api?.connection?.readyState !== 1) return;
            try {
                this.api.send({ ping: 1 });
            } catch {
                // The close handler will reconnect.
            }
        }, DERIV_OPTIONS_HEARTBEAT_MS);
    }

    stopOptionsHeartbeat() {
        if (this.options_heartbeat) {
            clearInterval(this.options_heartbeat);
            this.options_heartbeat = null;
        }
    }

    scheduleOptionsReconnect() {
        if (this.options_manual_close) return;
        if (this.options_reconnect_timer) return;
        const delay = Math.min(30000, 2000 * 2 ** Math.min(this.options_reconnect_attempts, 4));
        this.options_reconnect_attempts += 1;
        this.options_reconnect_timer = setTimeout(() => {
            this.options_reconnect_timer = null;
            this.initOptionsConnection(true);
        }, delay);
    }

    /**
     * Close the Options API socket and clear its local state.
     * The OAuth session in sessionStorage is not changed here.
     */
    teardownOptionsConnection(manual = true) {
        if (manual) this.options_manual_close = true;
        this.stopOptionsHeartbeat();
        if (this.options_reconnect_timer) {
            clearTimeout(this.options_reconnect_timer);
            this.options_reconnect_timer = null;
        }
        if (this.api) {
            this.unsubscribeAllSubscriptions();
            const connection = this.api.connection;
            if (connection) {
                if (this.options_onsocketopen) connection.removeEventListener('open', this.options_onsocketopen);
                if (this.options_onsocketclose) connection.removeEventListener('close', this.options_onsocketclose);
            }
            try {
                this.api.disconnect();
            } catch {
                // The socket may already be closed.
            }
            this.api = null;
        }
        this.options_onsocketopen = null;
        this.options_onsocketclose = null;
        this.options_account_id = '';
        this.token = '';
        this.is_authorized = false;
        this.account_id = '';
        setIsAuthorized(false);
        setAccountList([]);
        setAuthData(null);
        // A reconnect must not look like a sign-out. When the OAuth session is
        // still valid, keep the signed-in account visible on the header and on
        // every page while the new socket opens. A real sign-out clears the
        // session before this teardown.
        const session = getOAuthSession();
        if (session) this.applyOAuthAccount(session);
        setConnectionStatus(CONNECTION_STATUS.CLOSED);
        this.toggleRunButton(false);
    }

    /** Public cleanup used on sign-out. */
    disconnectOptionsConnection() {
        this.teardownOptionsConnection(true);
    }

    /**
     * Make one verified OAuth account the active trading connection.
     * The old socket is closed before a new OTP connection opens, so data
     * from two accounts is never mixed on one socket.
     */
    async switchOAuthAccount(account_id: string) {
        const next = setActiveOAuthAccount(account_id);
        if (!next) return;
        if (this.isOptionsMode() && this.api) {
            await this.init(true);
        }
    }

    /** Seed the app stores with the real accounts and balances from REST. */
    applyOAuthAccount(session: ReturnType<typeof getOAuthSession>) {
        if (!session) return;
        const auth = buildOAuthAuthData(session);
        this.account_info = auth;
        this.account_id = session.active_account_id || this.account_id;
        setAccountList(auth.account_list as unknown as TAuthData['account_list']);
        setAuthData(auth as unknown as TAuthData);
        setIsAuthorized(true);
        this.is_authorized = true;
        try {
            localStorage.setItem('clientAccounts', JSON.stringify(buildOAuthClientAccounts(session)));
            localStorage.setItem('client_account_details', JSON.stringify(auth.account_list));
            const balances = buildOAuthAllAccountsBalance(session);
            localStorage.setItem('client_account_balances', JSON.stringify(balances));
        } catch {
            // Storage can be blocked. The session in memory still works.
        }
    }

    handleOAuthSessionExpired() {
        clearOAuthSession();
        this.options_status_message = 'Your Deriv session expired. Sign in with Deriv again.';
        this.teardownOptionsConnection(true);
        globalObserver.emit('InvalidToken', {
            error: { code: 'InvalidToken', message: this.options_status_message },
        });
    }

    getConnectionStatus() {
        if (this.api?.connection) {
            const ready_state = this.api.connection.readyState;
            return socket_state[ready_state as keyof typeof socket_state] || 'Unknown';
        }
        return 'Socket not initialized';
    }

    terminate() {
        if (this.isOptionsMode()) {
            this.teardownOptionsConnection(true);
            return;
        }
        // eslint-disable-next-line no-console
        if (this.api) this.api.disconnect();
    }

    initEventListeners() {
        if (this.online_listeners_added) return;
        this.online_listeners_added = true;
        if (window) {
            window.addEventListener('online', this.reconnectIfNotConnected);
            window.addEventListener('focus', this.reconnectIfNotConnected);
        }
    }

    async createNewInstance(account_id: string) {
        if (this.account_id !== account_id) {
            await this.init();
        }
    }

    reconnectIfNotConnected = () => {
        if (this.isOptionsMode()) {
            if (
                !this.options_manual_close &&
                this.api &&
                this.api.connection?.readyState &&
                this.api.connection.readyState > 1
            ) {
                this.scheduleOptionsReconnect();
            }
            return;
        }
        // eslint-disable-next-line no-console
        console.log('connection state: ', this.api?.connection?.readyState);
        if (this.api?.connection?.readyState && this.api?.connection?.readyState > 1) {
            // eslint-disable-next-line no-console
            console.log('Info: Connection to the server was closed, trying to reconnect.');
            this.init(true);
        }
    };

    async authorizeAndSubscribe() {
        const token = V2GetActiveToken();
        if (!token || !this.api) return;
        this.token = token;
        this.account_id = V2GetActiveClientId() ?? '';
        setIsAuthorizing(true);
        setIsAuthorized(false);

        try {
            const { authorize, error } = await this.api.authorize(this.token);
            if (error) {
                if (error.code === 'InvalidToken') {
                    const is_tmb_enabled = window.is_tmb_enabled === true;
                    if (Cookies.get('logged_state') === 'true' && !is_tmb_enabled) {
                        globalObserver.emit('InvalidToken', { error });
                    } else {
                        clearAuthData();
                    }
                } else {
                    console.error('Authorization error:', error);
                }
                setIsAuthorizing(false);
                return error;
            }

            this.account_info = authorize;
            setAccountList(authorize?.account_list || []);
            setAuthData(authorize);
            setIsAuthorized(true);
            this.is_authorized = true;
            localStorage.setItem('client_account_details', JSON.stringify(authorize?.account_list));
            localStorage.setItem('client.country', authorize?.country);

            if (this.has_active_symbols) {
                this.toggleRunButton(false);
            } else {
                this.active_symbols_promise = this.getActiveSymbols();
            }
            this.subscribe();
            // this.getSelfExclusion(); commented this so we dont call it from two places
        } catch (e) {
            console.error('Authorization failed:', e);
            this.is_authorized = false;
            clearAuthData();
            setIsAuthorized(false);
            globalObserver.emit('Error', e);
        } finally {
            setIsAuthorizing(false);
        }
    }

    async getSelfExclusion() {
        if (!this.api || !this.is_authorized) return;
        await this.api.getSelfExclusion();
        // TODO: fix self exclusion
    }

    async subscribe() {
        const subscribeToStream = (streamName: string) => {
            return doUntilDone(
                () => {
                    const subscription = this.api?.send({
                        [streamName]: 1,
                        subscribe: 1,
                        ...(streamName === 'balance' ? { account: 'all' } : {}),
                    });
                    if (subscription) {
                        this.current_auth_subscriptions.push(subscription);
                    }
                    return subscription;
                },
                [],
                this
            );
        };

        const streamsToSubscribe = ['balance', 'transaction', 'proposal_open_contract'];

        await Promise.all(streamsToSubscribe.map(subscribeToStream));
    }

    getActiveSymbols = async () => {
        if (!this.api) return [];
        try {
            const response = await doUntilDone(
                () => this.api?.send({ active_symbols: 'brief' }),
                ['RateLimit', 'DisconnectError'],
                this
            );
            const active_symbols = Array.isArray((response as { active_symbols?: unknown })?.active_symbols)
                ? ((response as { active_symbols: Array<{ symbol: string; pip: string }> }).active_symbols ?? [])
                : [];
            const pip_sizes = {};
            if (active_symbols.length) this.has_active_symbols = true;
            active_symbols.forEach(({ symbol, pip }) => {
                (pip_sizes as Record<string, number>)[symbol] = +(+pip).toExponential().substring(3);
            });
            this.pip_sizes = pip_sizes as Record<string, number>;
            this.toggleRunButton(false);
            if (active_symbols.length) this.active_symbols = active_symbols;
            try {
                window.dispatchEvent(
                    new CustomEvent('davies:active-symbols-updated', { detail: { count: active_symbols.length } })
                );
            } catch {
                // CustomEvent can be blocked in some test environments.
            }
            if (!active_symbols.length && !this.options_status_message) {
                this.options_status_message = 'Deriv did not send the market list. Check the connection.';
            }
            return active_symbols;
        } catch (error) {
            const message =
                (error as { error?: { message?: string } })?.error?.message ||
                (error as Error)?.message ||
                'Deriv did not send the market list. Check the connection.';
            if (!this.options_status_message) this.options_status_message = message;
            return [];
        }
    };

    toggleRunButton = (toggle: boolean) => {
        const run_button = document.querySelector('#db-animation__run-button');
        if (!run_button) return;
        (run_button as HTMLButtonElement).disabled = toggle;
    };

    setIsRunning(toggle = false) {
        this.is_running = toggle;
    }

    pushSubscription(subscription: CurrentSubscription) {
        this.subscriptions.push(subscription);
    }

    clearSubscriptions() {
        this.subscriptions.forEach(s => s.unsubscribe());
        this.subscriptions = [];

        // Resetting timeout resolvers
        const global_timeouts = globalObserver.getState('global_timeouts') ?? [];

        global_timeouts.forEach((_: unknown, i: number) => {
            clearTimeout(i);
        });
    }
}

export const api_base = new APIBase();
