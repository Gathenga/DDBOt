/**
 * Deriv OAuth configuration boundary.
 *
 * This module only reads the owner's settings and reports what is missing.
 * It never invents an application ID and it never stores a token.
 *
 * Build-time variables:
 *   DERIV_APP_ID       - the application ID from the Deriv developer dashboard
 *   DERIV_REDIRECT_URI - the exact callback URL registered for that application
 *
 * Two app types exist:
 *   - Legacy app (numeric ID, for example 65555): uses Deriv's older OIDC
 *     client (oauth.deriv.com) and the WebSocket `authorize` call.
 *   - New Derivi API app (letters and digits, for example 35eTzf6...): uses
 *     Deriv OAuth 2.0 with PKCE at auth.deriv.com, scopes `trade account_manage`
 *     and the REST API at api.derivws.com. These scopes match the Deriv App ID
 *     settings (Trade and Account management).
 *
 * A frontend-only app cannot keep a client secret. Do not add one here.
 */

export type TOAuthConfig = {
    app_id: string;
    redirect_uri: string;
    is_legacy_app: boolean;
    configured: boolean;
    problems: string[];
    warnings: string[];
    authorize_endpoint: string;
    token_endpoint: string;
    revoke_endpoint: string;
    api_base: string;
    scope: string;
};

export const DERIV_AUTH_ORIGIN = 'https://auth.deriv.com';
export const DERIV_API_BASE = 'https://api.derivws.com';
export const DERIV_OAUTH_SCOPE = 'trade account_manage';

const APP_ID_PATTERN = /^[A-Za-z0-9_-]{5,64}$/;
const LEGACY_APP_ID_PATTERN = /^[0-9]+$/;

const readStoredAppId = (): string => {
    try {
        return window.localStorage.getItem('config.app_id') ?? '';
    } catch {
        return '';
    }
};

const readEnvAppId = (): string => (process.env.DERIV_APP_ID ?? '').trim();

const isAllowedCallback = (url: URL): boolean => {
    if (url.protocol === 'https:') return true;
    // Deriv allows http://localhost for local development only.
    return url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1');
};

export const getOAuthConfig = (): TOAuthConfig => {
    const env_app_id = readEnvAppId();
    const app_id = env_app_id || readStoredAppId();
    const env_redirect = (process.env.DERIV_REDIRECT_URI ?? '').trim();
    const redirect_uri = env_redirect || `${window.location.origin}/callback`;
    const problems: string[] = [];
    const warnings: string[] = [];

    if (!app_id) {
        problems.push('No Deriv application ID is set. Set DERIV_APP_ID before the build.');
    } else if (!APP_ID_PATTERN.test(app_id)) {
        problems.push("The Deriv application ID may contain only letters, numbers, '-' and '_'.");
    }

    let parsed_redirect: URL | null = null;
    try {
        parsed_redirect = new URL(redirect_uri);
    } catch {
        problems.push('The redirect URI is not a valid URL.');
    }

    if (parsed_redirect) {
        if (!isAllowedCallback(parsed_redirect)) {
            problems.push('The redirect URI must use HTTPS (http://localhost is allowed for development).');
        }
        if (parsed_redirect.pathname.replace(/\/+$/, '') !== '/callback') {
            problems.push('The redirect URI must end with /callback to match the callback route of this app.');
        }
        try {
            if (parsed_redirect.origin !== window.location.origin) {
                warnings.push(
                    `The callback URL host (${parsed_redirect.origin}) does not match this site (${window.location.origin}). Deriv returns the sign-in to the callback URL host.`
                );
            }
        } catch {
            // window.location is not available in some tests. No warning.
        }
    }

    const is_legacy_app = LEGACY_APP_ID_PATTERN.test(app_id);

    return {
        app_id,
        redirect_uri,
        is_legacy_app,
        configured: problems.length === 0,
        problems,
        warnings,
        authorize_endpoint: `${DERIV_AUTH_ORIGIN}/oauth2/auth`,
        token_endpoint: `${DERIV_AUTH_ORIGIN}/oauth2/token`,
        revoke_endpoint: `${DERIV_AUTH_ORIGIN}/oauth2/revoke`,
        api_base: DERIV_API_BASE,
        scope: DERIV_OAUTH_SCOPE,
    };
};

export const getOAuthRedirectUri = (): string => getOAuthConfig().redirect_uri;

/**
 * The existing official OIDC client reads the app id from localStorage
 * (`config.app_id`). Keep that key in sync with a configured legacy app id so
 * the client uses the owner's application and not the domain default.
 * A new-style (alphanumeric) app id is not written there because that key is
 * also used for the legacy WebSocket app id.
 */
export const syncLegacyOAuthAppId = (): void => {
    const env_app_id = readEnvAppId();
    if (!env_app_id || !LEGACY_APP_ID_PATTERN.test(env_app_id)) return;
    try {
        window.localStorage.setItem('config.app_id', env_app_id);
    } catch {
        // Storage can be blocked. The legacy client then uses its default.
    }
};
