import { getOAuthConfig, syncLegacyOAuthAppId } from '../oauth-config';

describe('OAuth configuration', () => {
    const original_app_id = process.env.DERIV_APP_ID;
    const original_redirect = process.env.DERIV_REDIRECT_URI;
    const origin = window.location.origin;

    beforeEach(() => {
        window.localStorage.clear();
        delete process.env.DERIV_APP_ID;
        delete process.env.DERIV_REDIRECT_URI;
    });

    afterAll(() => {
        if (original_app_id === undefined) delete process.env.DERIV_APP_ID;
        else process.env.DERIV_APP_ID = original_app_id;
        if (original_redirect === undefined) delete process.env.DERIV_REDIRECT_URI;
        else process.env.DERIV_REDIRECT_URI = original_redirect;
    });

    it('reports a missing application ID', () => {
        const config = getOAuthConfig();
        expect(config.configured).toBe(false);
        expect(config.problems.join(' ')).toContain('application ID');
    });

    it('accepts a numeric (legacy) application ID and an HTTPS callback', () => {
        process.env.DERIV_APP_ID = '12345';
        process.env.DERIV_REDIRECT_URI = `${origin}/callback`;
        const config = getOAuthConfig();
        expect(config.configured).toBe(true);
        expect(config.is_legacy_app).toBe(true);
        expect(config.app_id).toBe('12345');
        expect(config.redirect_uri).toBe(`${origin}/callback`);
    });

    it('accepts the new Deriv API application ID (letters and digits)', () => {
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        process.env.DERIV_REDIRECT_URI = `${origin}/callback`;
        const config = getOAuthConfig();
        expect(config.configured).toBe(true);
        expect(config.is_legacy_app).toBe(false);
        expect(config.authorize_endpoint).toBe('https://auth.deriv.com/oauth2/auth');
        expect(config.token_endpoint).toBe('https://auth.deriv.com/oauth2/token');
        expect(config.scope).toBe('trade account_manage');
    });

    it('rejects an application ID with unsupported characters', () => {
        process.env.DERIV_APP_ID = 'abc def';
        process.env.DERIV_REDIRECT_URI = `${origin}/callback`;
        expect(getOAuthConfig().problems.join(' ')).toContain('letters, numbers');
    });

    it('rejects a non-HTTPS callback except http://localhost', () => {
        process.env.DERIV_APP_ID = '12345';
        process.env.DERIV_REDIRECT_URI = 'http://example.com/callback';
        expect(getOAuthConfig().problems.join(' ')).toContain('HTTPS');

        process.env.DERIV_REDIRECT_URI = 'http://localhost:3000/callback';
        expect(getOAuthConfig().configured).toBe(true);
    });

    it('rejects a callback path that is not /callback', () => {
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        process.env.DERIV_REDIRECT_URI = `${origin}/`;
        expect(getOAuthConfig().problems.join(' ')).toContain('/callback');
    });

    it('warns when the callback host does not match this site', () => {
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        process.env.DERIV_REDIRECT_URI = 'https://other.example/callback';
        const config = getOAuthConfig();
        expect(config.configured).toBe(true);
        expect(config.warnings.join(' ')).toContain('does not match this site');
    });

    it('does not warn when the callback host matches this site', () => {
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        process.env.DERIV_REDIRECT_URI = `${origin}/callback`;
        expect(getOAuthConfig().warnings).toEqual([]);
    });

    it('falls back to the stored app ID', () => {
        window.localStorage.setItem('config.app_id', '777');
        process.env.DERIV_REDIRECT_URI = `${origin}/callback`;
        expect(getOAuthConfig().app_id).toBe('777');
    });

    it('writes a legacy app ID to localStorage for the official OIDC client', () => {
        window.localStorage.setItem('config.app_id', '36300');
        process.env.DERIV_APP_ID = '12345';
        syncLegacyOAuthAppId();
        expect(window.localStorage.getItem('config.app_id')).toBe('12345');
    });

    it('does not write a new-style app ID to the legacy WebSocket app id key', () => {
        window.localStorage.setItem('config.app_id', '36300');
        process.env.DERIV_APP_ID = '35eTzf6avhXdXL8mYjJQE';
        syncLegacyOAuthAppId();
        expect(window.localStorage.getItem('config.app_id')).toBe('36300');
    });
});
