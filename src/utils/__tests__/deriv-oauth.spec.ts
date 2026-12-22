import {
    buildOAuthLoginUrl,
    clearOAuthSession,
    createCodeChallenge,
    createCodeVerifier,
    createOAuthState,
    getOAuthSession,
    handleOAuthCallback,
    openOAuthLogin,
    setActiveOAuthAccount,
    signOutDerivOAuth,
} from '../deriv-oauth';
import { getOAuthConfig, TOAuthConfig } from '../oauth-config';

const makeConfig = (overrides: Partial<TOAuthConfig> = {}): TOAuthConfig => ({
    app_id: '35eTzf6avhXdXL8mYjJQE',
    redirect_uri: 'https://app.example/callback',
    is_legacy_app: false,
    configured: true,
    problems: [],
    warnings: [],
    authorize_endpoint: 'https://auth.deriv.com/oauth2/auth',
    token_endpoint: 'https://auth.deriv.com/oauth2/token',
    revoke_endpoint: 'https://auth.deriv.com/oauth2/revoke',
    api_base: 'https://api.derivws.com',
    scope: 'trade account_manage',
    ...overrides,
});

const jsonResponse = (status: number, body: unknown) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    }) as Response;

const ACCOUNTS = [
    {
        account_id: 'DOT90004580',
        balance: 10000,
        currency: 'USD',
        group: 'row',
        status: 'active',
        account_type: 'demo',
    },
    { account_id: 'CR1234', balance: 25.5, currency: 'USD', group: 'row', status: 'active', account_type: 'real' },
];

// jsdom has no Web Crypto API. Use the Node Web Crypto API for the PKCE test.
beforeAll(() => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { webcrypto } = require('crypto');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { TextEncoder, TextDecoder } = require('util');
    if (!window.crypto?.subtle) {
        Object.defineProperty(window, 'crypto', { value: webcrypto, configurable: true });
    }
    if (typeof globalThis.TextEncoder === 'undefined') {
        globalThis.TextEncoder = TextEncoder;
        globalThis.TextDecoder = TextDecoder;
    }
});

describe('Deriv OAuth 2.0 (PKCE) flow', () => {
    beforeEach(() => {
        window.sessionStorage.clear();
        window.localStorage.clear();
        jest.restoreAllMocks();
    });

    it('builds the official authorization URL with the registered values', () => {
        const config = makeConfig();
        const url = new URL(buildOAuthLoginUrl(config, 'state-1234', 'challenge-abc'));
        expect(url.origin + url.pathname).toBe('https://auth.deriv.com/oauth2/auth');
        expect(url.searchParams.get('response_type')).toBe('code');
        expect(url.searchParams.get('client_id')).toBe('35eTzf6avhXdXL8mYjJQE');
        expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/callback');
        expect(url.searchParams.get('scope')).toBe('trade account_manage');
        expect(url.searchParams.get('state')).toBe('state-1234');
        expect(url.searchParams.get('code_challenge')).toBe('challenge-abc');
        expect(url.searchParams.get('code_challenge_method')).toBe('S256');
        // Login uses the standard parameters only. Deriv manages consent.
        expect(url.searchParams.has('prompt')).toBe(false);
    });

    it('keeps a top-level login in the same tab and browser context', () => {
        const openWindow = jest.fn();
        const navigate = jest.fn();
        openOAuthLogin('https://auth.deriv.com/oauth2/auth?x=1', {
            embedded: false,
            openWindow,
            navigate,
        });
        expect(openWindow).not.toHaveBeenCalled();
        expect(navigate).toHaveBeenCalledWith('https://auth.deriv.com/oauth2/auth?x=1');
    });

    it('opens login in a new top-level tab when the app runs inside a preview frame', () => {
        const login_tab = { opener: window } as Window;
        const openWindow = jest.fn(() => login_tab);
        const navigate = jest.fn();
        openOAuthLogin('https://auth.deriv.com/oauth2/auth?x=1', {
            embedded: true,
            openWindow,
            navigate,
        });
        expect(openWindow).toHaveBeenCalledWith('https://auth.deriv.com/oauth2/auth?x=1', '_blank');
        expect(login_tab.opener).toBeNull();
        expect(navigate).not.toHaveBeenCalled();
    });

    it('falls back to the current tab when the browser blocks the new login tab', () => {
        const openWindow = jest.fn(() => null);
        const navigate = jest.fn();
        openOAuthLogin('https://auth.deriv.com/oauth2/auth?x=1', {
            embedded: true,
            openWindow,
            navigate,
        });
        expect(navigate).toHaveBeenCalledWith('https://auth.deriv.com/oauth2/auth?x=1');
    });

    it('creates a PKCE verifier and state with enough entropy', () => {
        const verifier = createCodeVerifier();
        const state = createOAuthState();
        expect(verifier).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
        expect(state).toMatch(/^[A-Za-z0-9_-]{24,}$/);
        expect(createCodeVerifier()).not.toBe(verifier);
    });

    it('creates the S256 code challenge (RFC 7636 test vector)', async () => {
        const verifier = 'dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk';
        expect(await createCodeChallenge(verifier)).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    });

    it('reports an error from Deriv without calling the token endpoint', async () => {
        const fetchImpl = jest.fn();
        const result = await handleOAuthCallback('?error=access_denied&error_description=User+cancelled', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
        });
        expect(result).toEqual({ ok: false, message: 'User cancelled' });
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('rejects a callback when the state does not match the stored state', async () => {
        window.sessionStorage.setItem('davies-deriv-oauth-state', 'state-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-verifier', 'verifier-1234');
        const fetchImpl = jest.fn();
        const result = await handleOAuthCallback('?code=abc&state=other', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
        });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toContain('did not match');
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('reports a missing configuration before any network call', async () => {
        const result = await handleOAuthCallback('?code=abc&state=state-1234', {
            config: makeConfig({ configured: false, problems: ['No Deriv application ID is set.'] }),
        });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toContain('No Deriv application ID');
    });

    it('exchanges the code and loads the accounts with a Bearer token', async () => {
        window.sessionStorage.setItem('davies-deriv-oauth-state', 'state-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-verifier', 'verifier-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-account', 'CR1234');

        const fetchImpl = jest
            .fn()
            .mockResolvedValueOnce(jsonResponse(200, { access_token: 'access-1', expires_in: 3600 }))
            .mockResolvedValueOnce(jsonResponse(200, { data: ACCOUNTS }));

        const now = Date.now();
        const result = await handleOAuthCallback('?code=code-1&state=state-1234', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
            now: () => now,
        });

        expect(result.ok).toBe(true);
        if (result.ok) {
            expect(result.session.access_token).toBe('access-1');
            expect(result.session.accounts).toHaveLength(2);
            expect(result.session.active_account_id).toBe('CR1234');
            expect(result.session.expires_at).toBe(now + 3600 * 1000);
        }

        const [token_url, token_init] = fetchImpl.mock.calls[0];
        expect(token_url).toBe('https://auth.deriv.com/oauth2/token');
        const body = new URLSearchParams(String(token_init.body));
        expect(body.get('grant_type')).toBe('authorization_code');
        expect(body.get('client_id')).toBe('35eTzf6avhXdXL8mYjJQE');
        expect(body.get('code')).toBe('code-1');
        expect(body.get('code_verifier')).toBe('verifier-1234');
        expect(body.get('redirect_uri')).toBe('https://app.example/callback');

        const [accounts_url, accounts_init] = fetchImpl.mock.calls[1];
        expect(accounts_url).toBe('https://api.derivws.com/trading/v1/options/accounts');
        expect(accounts_init.headers.Authorization).toBe('Bearer access-1');
        expect(accounts_init.headers['Deriv-App-ID']).toBeUndefined();

        // One-time values are removed. The session is shared by all tabs so
        // /astra uses the same signed-in Deriv account as the rest of the site.
        expect(window.sessionStorage.getItem('davies-deriv-oauth-verifier')).toBeNull();
        expect(window.sessionStorage.getItem('davies-deriv-oauth-state')).toBeNull();
        expect(getOAuthSession()).not.toBeNull();
        expect(window.localStorage.getItem('davies-deriv-oauth-session')).not.toBeNull();
    });

    it('returns a clear error when the token endpoint rejects the code', async () => {
        window.sessionStorage.setItem('davies-deriv-oauth-state', 'state-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-verifier', 'verifier-1234');
        const fetchImpl = jest
            .fn()
            .mockResolvedValueOnce(
                jsonResponse(400, { error: 'invalid_grant', error_description: 'The code is invalid or expired' })
            );

        const result = await handleOAuthCallback('?code=code-1&state=state-1234', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
        });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toBe('The code is invalid or expired');
        expect(getOAuthSession()).toBeNull();
    });

    it('returns a clear error when Deriv rejects the access token', async () => {
        window.sessionStorage.setItem('davies-deriv-oauth-state', 'state-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-verifier', 'verifier-1234');
        const fetchImpl = jest
            .fn()
            .mockResolvedValueOnce(jsonResponse(200, { access_token: 'access-1', expires_in: 3600 }))
            .mockResolvedValueOnce(jsonResponse(401, {}));

        const result = await handleOAuthCallback('?code=code-1&state=state-1234', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
        });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.message).toContain('rejected the access token');
        expect(getOAuthSession()).toBeNull();
    });

    it('switches the active account inside the stored session', async () => {
        window.sessionStorage.setItem('davies-deriv-oauth-state', 'state-1234');
        window.sessionStorage.setItem('davies-deriv-oauth-verifier', 'verifier-1234');
        const fetchImpl = jest
            .fn()
            .mockResolvedValueOnce(jsonResponse(200, { access_token: 'access-1', expires_in: 3600 }))
            .mockResolvedValueOnce(jsonResponse(200, { data: ACCOUNTS }));
        await handleOAuthCallback('?code=code-1&state=state-1234', {
            fetchImpl: fetchImpl as unknown as typeof fetch,
            config: makeConfig(),
        });

        const switched = setActiveOAuthAccount('CR1234');
        expect(switched?.active_account_id).toBe('CR1234');
        expect(getOAuthSession()?.active_account_id).toBe('CR1234');

        // An unknown account does not change the active account.
        expect(setActiveOAuthAccount('UNKNOWN')?.active_account_id).toBe('CR1234');
    });

    it('ignores an expired session and clears it', () => {
        window.sessionStorage.setItem(
            'davies-deriv-oauth-session',
            JSON.stringify({
                access_token: 'old',
                expires_at: Date.now() - 1000,
                accounts: ACCOUNTS,
                active_account_id: 'CR1234',
            })
        );
        expect(getOAuthSession()).toBeNull();
        expect(window.sessionStorage.getItem('davies-deriv-oauth-session')).toBeNull();
    });

    it('signs out by revoking the token and clearing the session', async () => {
        window.sessionStorage.setItem(
            'davies-deriv-oauth-session',
            JSON.stringify({
                access_token: 'access-1',
                expires_at: Date.now() + 3600 * 1000,
                accounts: ACCOUNTS,
                active_account_id: 'CR1234',
            })
        );
        const fetchImpl = jest.fn().mockResolvedValueOnce(jsonResponse(200, {}));
        await signOutDerivOAuth({ fetchImpl: fetchImpl as unknown as typeof fetch, config: makeConfig() });

        expect(fetchImpl).toHaveBeenCalledTimes(1);
        const [revoke_url, revoke_init] = fetchImpl.mock.calls[0];
        expect(revoke_url).toBe('https://auth.deriv.com/oauth2/revoke');
        const body = new URLSearchParams(String(revoke_init.body));
        expect(body.get('token')).toBe('access-1');
        expect(body.get('client_id')).toBe('35eTzf6avhXdXL8mYjJQE');
        expect(getOAuthSession()).toBeNull();
        clearOAuthSession();
    });

    it('reads the app id and redirect URI from the build environment', () => {
        const original_app_id = process.env.DERIV_APP_ID;
        const original_redirect = process.env.DERIV_REDIRECT_URI;
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        process.env.DERIV_REDIRECT_URI = `${window.location.origin}/callback`;
        const config = getOAuthConfig();
        expect(config.is_legacy_app).toBe(false);
        expect(config.configured).toBe(true);
        if (original_app_id === undefined) delete process.env.DERIV_APP_ID;
        else process.env.DERIV_APP_ID = original_app_id;
        if (original_redirect === undefined) delete process.env.DERIV_REDIRECT_URI;
        else process.env.DERIV_REDIRECT_URI = original_redirect;
    });
});
