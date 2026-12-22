/**
 * Deriv OAuth 2.0 Authorization Code flow with PKCE for new-style Deriv API
 * applications (client_id from developers.deriv.com, auth.deriv.com).
 *
 * Flow:
 *   1. startDerivOAuthLogin(): create PKCE verifier + state, save them in
 *      sessionStorage, go to https://auth.deriv.com/oauth2/auth.
 *   2. Deriv returns to the registered callback URL with ?code=...&state=...
 *   3. handleOAuthCallback(): verify state, exchange the code for an access
 *      token, read the account list, keep the session in sessionStorage.
 *
 * The access token is never put in a URL, never logged and never written to
 * localStorage. It is cleared on sign-out and when the tab closes.
 * Deriv recommends a backend for the code exchange in production. This app has
 * no backend, so the exchange happens here with PKCE as a public client.
 */
import { getOAuthConfig, TOAuthConfig } from './oauth-config';

const VERIFIER_KEY = 'davies-deriv-oauth-verifier';
const STATE_KEY = 'davies-deriv-oauth-state';
const ACCOUNT_KEY = 'davies-deriv-oauth-account';
const SESSION_KEY = 'davies-deriv-oauth-session';

export type TDerivOAuthAccount = {
    account_id: string;
    balance: number;
    currency: string;
    group: string;
    status: string;
    account_type: string;
};

export type TDerivOAuthSession = {
    access_token: string;
    expires_at: number;
    accounts: TDerivOAuthAccount[];
    active_account_id: string;
};

export type TOAuthCallbackResult = { ok: true; session: TDerivOAuthSession } | { ok: false; message: string };

/** A Deriv demo (virtual) account from the Options accounts endpoint. */
export const isOAuthDemoAccount = (account: Pick<TDerivOAuthAccount, 'account_type' | 'account_id'>): boolean =>
    account.account_type === 'demo' ||
    account.account_type === 'virtual' ||
    /^VR/i.test(String(account.account_id ?? ''));

/** Pick the account that matches a login request hint (account id, 'demo', or currency). */
export const pickRequestedOAuthAccount = (
    accounts: TDerivOAuthAccount[],
    wanted: string | null | undefined,
    previous_active_id?: string
): string => {
    const hint = String(wanted ?? '').trim();
    const valid = accounts ?? [];
    if (valid.length === 0) return '';
    if (previous_active_id && valid.some(account => account.account_id === previous_active_id)) {
        return previous_active_id;
    }
    if (hint) {
        const by_id = valid.find(account => account.account_id === hint || account.account_id === hint.toUpperCase());
        if (by_id) return by_id.account_id;
        const lower = hint.toLowerCase();
        if (lower === 'demo' || lower === 'virtual') {
            const demo = valid.find(account => isOAuthDemoAccount(account));
            if (demo) return demo.account_id;
        } else {
            const real = valid.find(
                account => !isOAuthDemoAccount(account) && String(account.currency || '').toLowerCase() === lower
            );
            if (real) return real.account_id;
        }
    }
    // No hint: open the real account when the session has one. DEMO stays
    // available in the switcher and is always one click away.
    const real = valid.find(account => !isOAuthDemoAccount(account));
    return (real ?? valid[0]).account_id;
};

/**
 * Re-read the accounts that this OAuth session can use, with their current
 * native balances. The access token is only sent in the Authorization header.
 * The active account is kept when it is still in the list.
 */
export const refreshOAuthAccounts = async (
    deps: { storage?: Storage; fetchImpl?: TFetch; config?: TOAuthConfig } = {}
): Promise<TDerivOAuthSession | null> => {
    const config = deps.config ?? getOAuthConfig();
    const storage = getStorage(deps.storage);
    const session = getOAuthSession(storage);
    if (!session) return null;
    const fetchImpl: TFetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    try {
        const accounts = await fetchAccounts(config, session.access_token, fetchImpl);
        if (!Array.isArray(accounts)) return session;
        const active_account_id =
            session.active_account_id && accounts.some(account => account.account_id === session.active_account_id)
                ? session.active_account_id
                : (accounts.find(account => !isOAuthDemoAccount(account)) ?? accounts[0])?.account_id ?? '';
        const next: TDerivOAuthSession = { ...session, accounts, active_account_id };
        writeSession(next, deps.storage);
        notifySession(next.active_account_id);
        return next;
    } catch {
        // Keep the known session. The caller shows the stored accounts.
        return session;
    }
};

type TFetch = typeof fetch;

type TOAuthDeps = {
    fetchImpl?: TFetch;
    config?: TOAuthConfig;
    storage?: Storage;
    now?: () => number;
};

// One-time PKCE values stay in this tab. The signed-in session is shared by
// every tab (and by /astra) so the whole app uses the same Deriv account.
const getStorage = (storage?: Storage): Storage => storage ?? window.sessionStorage;
const getSharedStorage = (): Storage => window.localStorage;

const sessionEventName = 'davies:oauth-session';
const notifySession = (active_account_id: string | null) => {
    try {
        window.dispatchEvent(new CustomEvent(sessionEventName, { detail: { active_account_id } }));
    } catch {
        // Older browsers without CustomEvent still read the session on the next render.
    }
};

const parseSession = (raw: string | null): TDerivOAuthSession | null => {
    if (!raw) return null;
    try {
        const session = JSON.parse(raw) as TDerivOAuthSession;
        if (!session?.access_token || !Array.isArray(session.accounts)) return null;
        return session;
    } catch {
        return null;
    }
};

const isExpired = (session: TDerivOAuthSession): boolean =>
    typeof session.expires_at === 'number' && session.expires_at <= Date.now();

const writeSession = (session: TDerivOAuthSession, storage?: Storage) => {
    const raw = JSON.stringify(session);
    if (storage) {
        storage.setItem(SESSION_KEY, raw);
        return;
    }
    try {
        getSharedStorage().setItem(SESSION_KEY, raw);
    } catch {
        // Private browsing can block storage. Keep the tab copy below.
        getStorage().setItem(SESSION_KEY, raw);
    }
};

const removeSession = (storage?: Storage) => {
    if (storage) {
        storage.removeItem(SESSION_KEY);
        return;
    }
    try {
        getSharedStorage().removeItem(SESSION_KEY);
    } catch {
        // Storage can be blocked.
    }
    try {
        getStorage().removeItem(SESSION_KEY);
    } catch {
        // Storage can be blocked.
    }
};

const to_base64url = (bytes: Uint8Array): string => {
    let binary = '';
    bytes.forEach(byte => {
        binary += String.fromCharCode(byte);
    });
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

export const createCodeVerifier = (): string => {
    const bytes = new Uint8Array(64);
    window.crypto.getRandomValues(bytes);
    return to_base64url(bytes);
};

export const createOAuthState = (): string => {
    const bytes = new Uint8Array(24);
    window.crypto.getRandomValues(bytes);
    return to_base64url(bytes);
};

export const createCodeChallenge = async (verifier: string): Promise<string> => {
    const subtle = window.crypto?.subtle;
    if (!subtle) {
        throw new Error('Sign-in needs a secure browser connection (HTTPS).');
    }
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(verifier));
    return to_base64url(new Uint8Array(digest));
};

/**
 * Build the official authorization URL. Do not add prompt or consent parameters:
 * Deriv manages the login, existing session and consent screens. Login uses the
 * standard OAuth2 + PKCE parameters with no additions.
 */
export const buildOAuthLoginUrl = (config: TOAuthConfig, state: string, challenge: string): string => {
    const url = new URL(config.authorize_endpoint);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', config.app_id);
    url.searchParams.set('redirect_uri', config.redirect_uri);
    url.searchParams.set('scope', config.scope);
    url.searchParams.set('state', state);
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return url.toString();
};

type TLoginNavigation = {
    embedded: boolean;
    openWindow: (url: string, target: string) => Window | null;
    navigate: (url: string) => void;
};

/**
 * Embedded previews cannot show Deriv's login page: Deriv sends
 * X-Frame-Options: DENY. Open the login in a new top-level tab instead. The new
 * tab keeps a copy of this tab's sessionStorage, so the PKCE values arrive with
 * it. A normal top-level page stays in the same tab and keeps the Deriv session
 * cookies in the same browser context.
 */
export const openOAuthLogin = (auth_url: string, navigation: TLoginNavigation): void => {
    if (navigation.embedded) {
        const login_tab = navigation.openWindow(auth_url, '_blank');
        if (login_tab) {
            try {
                login_tab.opener = null;
            } catch {
                // The tab still opens when the browser blocks the opener change.
            }
            return;
        }
    }
    navigation.navigate(auth_url);
};

const isEmbedded = (): boolean => {
    try {
        return window.top !== window.self;
    } catch {
        return true;
    }
};

export const startDerivOAuthLogin = async (
    options: {
        account?: string;
        storage?: Storage;
        config?: TOAuthConfig;
    } = {}
): Promise<void> => {
    const config = options.config ?? getOAuthConfig();
    if (!config.configured) {
        throw new Error(config.problems.join(' '));
    }
    const storage = getStorage(options.storage);
    const verifier = createCodeVerifier();
    const state = createOAuthState();
    const challenge = await createCodeChallenge(verifier);

    storage.setItem(VERIFIER_KEY, verifier);
    storage.setItem(STATE_KEY, state);
    if (options.account) storage.setItem(ACCOUNT_KEY, options.account);

    openOAuthLogin(buildOAuthLoginUrl(config, state, challenge), {
        embedded: isEmbedded(),
        openWindow: (url, target) => window.open(url, target),
        navigate: url => window.location.assign(url),
    });
};

type TTokenResponse = {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
};

const exchangeCode = async (
    config: TOAuthConfig,
    code: string,
    verifier: string,
    fetchImpl: TFetch
): Promise<{ access_token: string; expires_in: number }> => {
    const response = await fetchImpl(config.token_endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
            grant_type: 'authorization_code',
            client_id: config.app_id,
            code,
            code_verifier: verifier,
            redirect_uri: config.redirect_uri,
        }).toString(),
        credentials: 'omit',
        cache: 'no-store',
    });

    let body: TTokenResponse = {};
    try {
        body = (await response.json()) as TTokenResponse;
    } catch {
        body = {};
    }

    if (!response.ok || !body.access_token || typeof body.expires_in !== 'number' || body.expires_in <= 0) {
        const reason =
            body.error_description ||
            body.error ||
            `The token exchange failed (HTTP ${response.status}). Start the sign-in again.`;
        throw new Error(reason);
    }

    return { access_token: body.access_token, expires_in: body.expires_in };
};

const fetchAccounts = async (
    config: TOAuthConfig,
    access_token: string,
    fetchImpl: TFetch
): Promise<TDerivOAuthAccount[]> => {
    const response = await fetchImpl(`${config.api_base}/trading/v1/options/accounts`, {
        method: 'GET',
        headers: {
            Authorization: `Bearer ${access_token}`,
            Accept: 'application/json',
        },
        credentials: 'omit',
        cache: 'no-store',
    });

    if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
            throw new Error('Deriv rejected the access token. Start the sign-in again.');
        }
        throw new Error(`Deriv returned an error when loading the accounts (HTTP ${response.status}).`);
    }

    const body = (await response.json()) as { data?: TDerivOAuthAccount[] };
    if (!body || !Array.isArray(body.data)) {
        throw new Error('Deriv returned an unexpected account list.');
    }
    return body.data;
};

export const getOAuthSession = (storage?: Storage): TDerivOAuthSession | null => {
    try {
        const read = (store: Storage): TDerivOAuthSession | null => parseSession(store.getItem(SESSION_KEY));
        if (storage) {
            const session = read(storage);
            if (!session) return null;
            if (isExpired(session)) {
                removeSession(storage);
                return null;
            }
            return session;
        }
        const shared = read(getSharedStorage());
        if (shared) {
            if (isExpired(shared)) {
                removeSession();
                return null;
            }
            return shared;
        }
        const tab = read(getStorage());
        if (!tab) return null;
        if (isExpired(tab)) {
            removeSession();
            return null;
        }
        // An older tab-only session moves into the shared store so /astra and
        // other tabs use the same account context.
        try {
            getSharedStorage().setItem(SESSION_KEY, JSON.stringify(tab));
        } catch {
            // Keep using the tab copy when storage is blocked.
        }
        return tab;
    } catch {
        return null;
    }
};

export const clearOAuthSession = (storage?: Storage): void => {
    removeSession(storage);
    getStorage(storage).removeItem(ACCOUNT_KEY);
    notifySession(null);
};

export const setActiveOAuthAccount = (account_id: string, storage?: Storage): TDerivOAuthSession | null => {
    const session = getOAuthSession(storage);
    if (!session) return null;
    if (!session.accounts.some(account => account.account_id === account_id)) return session;
    const next = { ...session, active_account_id: account_id };
    writeSession(next, storage);
    notifySession(account_id);
    return next;
};

export const handleOAuthCallback = async (
    search: string = window.location.search,
    deps: TOAuthDeps = {}
): Promise<TOAuthCallbackResult> => {
    const config = deps.config ?? getOAuthConfig();
    const storage = getStorage(deps.storage);
    const now = deps.now ?? (() => Date.now());
    const params = new URLSearchParams(search);

    const error = params.get('error');
    if (error) {
        const description = params.get('error_description');
        return { ok: false, message: description || error };
    }

    if (!config.configured) {
        return { ok: false, message: config.problems.join(' ') };
    }

    const fetchImpl: TFetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    const state = params.get('state');
    const stored_state = storage.getItem(STATE_KEY);
    if (!state || !stored_state || state !== stored_state) {
        return {
            ok: false,
            message: 'The sign-in response did not match this window. Start the Deriv sign-in again.',
        };
    }

    const code = params.get('code');
    const verifier = storage.getItem(VERIFIER_KEY);
    if (!code) {
        return { ok: false, message: 'Deriv did not return an authorization code. Start the sign-in again.' };
    }
    if (!verifier) {
        return {
            ok: false,
            message: 'The sign-in started in another tab or expired. Start the Deriv sign-in again.',
        };
    }

    try {
        const token = await exchangeCode(config, code, verifier, fetchImpl);
        const accounts = await fetchAccounts(config, token.access_token, fetchImpl);

        const wanted_account = storage.getItem(ACCOUNT_KEY);
        const previous_session = getOAuthSession(deps.storage);
        const active_account_id = pickRequestedOAuthAccount(
            accounts,
            wanted_account,
            previous_session?.active_account_id
        );

        const session: TDerivOAuthSession = {
            access_token: token.access_token,
            expires_at: now() + token.expires_in * 1000,
            accounts,
            active_account_id,
        };
        writeSession(session, deps.storage);
        notifySession(session.active_account_id);
        storage.removeItem(VERIFIER_KEY);
        storage.removeItem(STATE_KEY);
        storage.removeItem(ACCOUNT_KEY);

        return { ok: true, session };
    } catch (error) {
        const message = error instanceof Error ? error.message : 'Deriv sign-in failed. Start the sign-in again.';
        return { ok: false, message };
    }
};

export const signOutDerivOAuth = async (deps: TOAuthDeps = {}): Promise<void> => {
    const config = deps.config ?? getOAuthConfig();
    const fetchImpl: TFetch = deps.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    const storage = getStorage(deps.storage);
    const session = getOAuthSession(deps.storage);

    if (session && config.app_id) {
        try {
            await fetchImpl(config.revoke_endpoint, {
                method: 'POST',
                headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
                body: new URLSearchParams({
                    token: session.access_token,
                    token_type_hint: 'access_token',
                    client_id: config.app_id,
                }).toString(),
                credentials: 'omit',
                cache: 'no-store',
            });
        } catch {
            // The local session is still cleared when the revoke call fails.
        }
    }

    clearOAuthSession(deps.storage);
    storage.removeItem(VERIFIER_KEY);
    storage.removeItem(STATE_KEY);
};

/** Format a Deriv account balance with the currency of that account. */
export const formatAccountBalance = (balance: number, currency: string): string => {
    try {
        return new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(balance);
    } catch {
        return `${balance} ${currency}`;
    }
};
