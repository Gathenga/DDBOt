/**
 * Deriv OAuth configuration boundary.
 *
 * The app already uses the official Deriv auth client. This module only reads
 * the owner's settings and reports what is missing. It never invents an
 * application ID and it never stores a token.
 *
 * Build-time variables:
 *   DERIV_APP_ID       - the numeric application ID from the Deriv developer site
 *   DERIV_REDIRECT_URI - the exact callback URL registered for that application
 *
 * A frontend-only app cannot keep a client secret. Do not add one here.
 */

export type TOAuthConfig = {
    app_id: string;
    redirect_uri: string;
    configured: boolean;
    problems: string[];
};

const readStoredAppId = (): string => {
    try {
        return window.localStorage.getItem('config.app_id') ?? '';
    } catch {
        return '';
    }
};

export const getOAuthConfig = (): TOAuthConfig => {
    const env_app_id = (process.env.DERIV_APP_ID ?? '').trim();
    const app_id = env_app_id || readStoredAppId();
    const env_redirect = (process.env.DERIV_REDIRECT_URI ?? '').trim();
    const redirect_uri = env_redirect || `${window.location.origin}/callback`;
    const problems: string[] = [];

    if (!app_id) {
        problems.push('No Deriv application ID is set. Set DERIV_APP_ID before the build.');
    } else if (!/^[0-9]+$/.test(app_id)) {
        problems.push('The Deriv application ID must contain digits only.');
    }

    if (!/^https:\/\//i.test(redirect_uri)) {
        problems.push('The redirect URI must use HTTPS.');
    }

    return {
        app_id,
        redirect_uri,
        configured: problems.length === 0,
        problems,
    };
};

export const getOAuthRedirectUri = (): string => getOAuthConfig().redirect_uri;
