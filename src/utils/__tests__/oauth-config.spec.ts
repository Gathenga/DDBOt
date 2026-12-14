import { getOAuthConfig } from '../oauth-config';

describe('OAuth configuration', () => {
    const original_app_id = process.env.DERIV_APP_ID;
    const original_redirect = process.env.DERIV_REDIRECT_URI;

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

    it('accepts a numeric application ID and an HTTPS callback', () => {
        process.env.DERIV_APP_ID = '12345';
        process.env.DERIV_REDIRECT_URI = 'https://example.com/callback';
        const config = getOAuthConfig();
        expect(config.configured).toBe(true);
        expect(config.app_id).toBe('12345');
        expect(config.redirect_uri).toBe('https://example.com/callback');
    });

    it('rejects a non-numeric application ID', () => {
        process.env.DERIV_APP_ID = 'abc';
        process.env.DERIV_REDIRECT_URI = 'https://example.com/callback';
        expect(getOAuthConfig().problems.join(' ')).toContain('digits only');
    });

    it('rejects a non-HTTPS callback', () => {
        process.env.DERIV_APP_ID = '12345';
        process.env.DERIV_REDIRECT_URI = 'http://example.com/callback';
        expect(getOAuthConfig().problems.join(' ')).toContain('HTTPS');
    });

    it('falls back to the stored app ID', () => {
        window.localStorage.setItem('config.app_id', '777');
        process.env.DERIV_REDIRECT_URI = 'https://example.com/callback';
        expect(getOAuthConfig().app_id).toBe('777');
    });
});
