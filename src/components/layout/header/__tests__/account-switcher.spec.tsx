import { act, render, screen, fireEvent } from '@testing-library/react';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';
import { useOauth2 } from '@/hooks/auth/useOauth2';
import AccountSwitcher from '../account-switcher';
import {
    DISPLAY_CURRENCY_KEY,
    FX_CACHE_KEY,
    FX_CACHE_VERSION,
    setDisplayCurrency,
} from '@/utils/display-currency';

jest.mock('@/hooks/useStore', () => ({ useStore: jest.fn() }));
jest.mock('@/hooks/useApiBase', () => ({ useApiBase: jest.fn() }));
jest.mock('@/hooks/auth/useOauth2', () => ({ useOauth2: jest.fn() }));
jest.mock('@/external/bot-skeleton', () => ({ api_base: { init: jest.fn(), api: null } }));
jest.mock('@/external/bot-skeleton/services/api/observables/connection-status-stream', () => ({
    CONNECTION_STATUS: { OPENED: 'opened' },
}));
jest.mock('@/utils/deriv-oauth', () => ({
    refreshOAuthAccounts: jest.fn(async () => null),
    setActiveOAuthAccount: jest.fn(() => null),
    startDerivOAuthLogin: jest.fn(),
}));
jest.mock('@/utils/oauth-config', () => ({
    getOAuthConfig: () => ({ is_legacy_app: false }),
}));
jest.mock('@/components/currency/currency-icon', () => ({
    CurrencyIcon: () => <span data-testid='currency-icon' />,
}));
jest.mock('@/components/display-currency/currency-flag', () => ({
    __esModule: true,
    default: () => <span data-testid='currency-flag' />,
}));
jest.mock('@deriv-com/translations', () => ({
    localize: (text: string) => text,
}));

const makeClient = (overrides: Record<string, unknown> = {}) => {
    const loginid = (overrides.loginid as string) ?? 'DOT93152813';
    const currency = (overrides.currency as string) ?? 'USD';
    const is_virtual = overrides.is_virtual !== undefined ? Boolean(overrides.is_virtual) : true;
    const balance = (overrides.balance as number) ?? 10000.25;
    return {
        loginid,
        is_virtual,
        currency,
        balance,
        accounts: {
            [loginid]: { loginid, is_virtual, currency, balance },
        },
        all_accounts_balance: { accounts: { [loginid]: { balance } } },
        account_list: [{ loginid, is_virtual, currency, balance }],
        setLoginId: jest.fn(),
        setCurrency: jest.fn(),
        setBalance: jest.fn(),
        setAllAccountsBalance: jest.fn(),
        logout: jest.fn(),
        ...overrides,
    };
};

const setup = (client: ReturnType<typeof makeClient>) => {
    (useStore as jest.Mock).mockReturnValue({ client, run_panel: { is_stop_button_visible: false } });
    (useApiBase as jest.Mock).mockReturnValue({ connectionStatus: 'opened' });
    (useOauth2 as jest.Mock).mockReturnValue({ oAuthLogout: jest.fn() });
    return render(<AccountSwitcher activeAccount={{ loginid: client.loginid, balance: client.balance }} />);
};

describe('AccountSwitcher header trigger', () => {
    beforeEach(() => {
        window.localStorage.removeItem(DISPLAY_CURRENCY_KEY);
        window.localStorage.removeItem(FX_CACHE_KEY);
    });

    it('shows a blue DEMO ACCOUNT badge beside the balance for a demo account', () => {
        setup(makeClient());
        const trigger = screen.getByRole('button', { name: /Demo account, balance/i });
        expect(trigger).toHaveTextContent('DEMO ACCOUNT10,000.25');
        expect(trigger).not.toHaveTextContent('REAL ACCOUNT');
        expect(trigger).not.toHaveTextContent('DOT93152813');
        expect(trigger).not.toHaveTextContent('USD');
        expect(trigger.querySelector('.davies-acc__trigger-flag')).toBeNull();
        expect(trigger.querySelector('.davies-acc__trigger-id')).toBeNull();
        const badge = trigger.querySelector('.davies-acc__type');
        expect(badge).not.toBeNull();
        expect(badge).toHaveClass('is-demo');
    });

    it('shows a green REAL ACCOUNT badge beside the balance for a real account', () => {
        setup(makeClient({ loginid: 'CR1234567', is_virtual: false, currency: 'USD', balance: 0 }));
        const trigger = screen.getByRole('button', { name: /Real account, balance/i });
        expect(trigger).toHaveTextContent('REAL ACCOUNT0.00');
        expect(trigger).not.toHaveTextContent('DEMO');
        expect(trigger).not.toHaveTextContent('CR1234567');
        expect(trigger).not.toHaveTextContent('USD');
        const badge = trigger.querySelector('.davies-acc__type');
        expect(badge).toHaveClass('is-real');
    });

    it('converts the header balance for the display currency and keeps the native amount', () => {
        window.localStorage.setItem(DISPLAY_CURRENCY_KEY, 'KES');
        window.localStorage.setItem(
            FX_CACHE_KEY,
            JSON.stringify({
                version: FX_CACHE_VERSION,
                per_usd: { USD: 1, KES: 130, GBP: 0.8, EUR: 0.92 },
                updated_at: Date.now(),
                source: 'test rates',
            })
        );
        setup(makeClient({ loginid: 'DOT93152813', is_virtual: true, currency: 'USD', balance: 100 }));
        const trigger = screen.getByRole('button', { name: /Demo account, balance/i });
        expect(trigger.querySelector('.davies-acc__trigger-balance')).toHaveTextContent('≈ KSh13,000.00');
        expect(trigger.querySelector('.davies-acc__trigger-native')).toHaveTextContent('100.00 USD');
        expect(trigger.getAttribute('aria-label')).toContain('converted from 100.00 USD');

        // A change of display currency updates the header at once.
        act(() => {
            setDisplayCurrency('GBP');
        });
        expect(trigger.querySelector('.davies-acc__trigger-balance')).toHaveTextContent('≈ £80.00');
        expect(trigger.querySelector('.davies-acc__trigger-native')).toHaveTextContent('100.00 USD');
    });

    it('falls back to the native balance when no exchange rate is available', () => {
        window.localStorage.setItem(DISPLAY_CURRENCY_KEY, 'KES');
        setup(makeClient({ loginid: 'DOT93152813', is_virtual: true, currency: 'USD', balance: 100 }));
        const trigger = screen.getByRole('button', { name: /Demo account, balance/i });
        expect(trigger.querySelector('.davies-acc__trigger-balance')).toHaveTextContent('100.00');
        expect(trigger.getAttribute('aria-label')).toContain('100.00 USD');
    });

    it('uses the actual account currency for the balance', () => {
        setup(makeClient({ loginid: 'VRTCKES1', is_virtual: true, currency: 'KES', balance: 1234567.5 }));
        const trigger = screen.getByRole('button', { name: /Demo account, balance/i });
        expect(trigger).toHaveTextContent('1,234,567.50');
        expect(trigger.getAttribute('aria-label')).toContain('KES');
    });

    it('updates the balance when live account data changes', () => {
        const { rerender } = setup(makeClient({ balance: 10000.25 }));
        expect(screen.getByRole('button', { name: /Demo account/i })).toHaveTextContent('10,000.25');
        const updated = makeClient({ balance: 10042.75 });
        (useStore as jest.Mock).mockReturnValue({ client: updated, run_panel: { is_stop_button_visible: false } });
        rerender(<AccountSwitcher activeAccount={{ loginid: 'DOT93152813', balance: 10042.75 }} />);
        expect(screen.getByRole('button', { name: /Demo account/i })).toHaveTextContent('10,042.75');
    });

    it('still opens the account dropdown when clicked', () => {
        setup(
            makeClient({
                account_list: [
                    { loginid: 'DOT93152813', is_virtual: true, currency: 'USD', balance: 10000.25 },
                    { loginid: 'CR1234567', is_virtual: false, currency: 'GBP', balance: 0 },
                ],
                accounts: {
                    DOT93152813: { loginid: 'DOT93152813', is_virtual: true, currency: 'USD', balance: 10000.25 },
                    CR1234567: { loginid: 'CR1234567', is_virtual: false, currency: 'GBP', balance: 0 },
                },
                all_accounts_balance: {
                    accounts: { DOT93152813: { balance: 10000.25 }, CR1234567: { balance: 0 } },
                },
            })
        );
        fireEvent.click(screen.getByRole('button', { name: /Demo account/i }));
        expect(screen.getByRole('menu', { name: 'Account selector' })).toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'REAL ACCOUNT' })).toBeInTheDocument();
        expect(screen.getByRole('region', { name: 'DEMO ACCOUNT' })).toBeInTheDocument();
    });
});
