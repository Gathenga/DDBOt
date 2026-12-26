import { render, screen, fireEvent } from '@testing-library/react';
import { useStore } from '@/hooks/useStore';
import { useApiBase } from '@/hooks/useApiBase';
import { useOauth2 } from '@/hooks/auth/useOauth2';
import AccountSwitcher from '../account-switcher';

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
    it('shows only the DEMO badge and the balance for a demo account', () => {
        setup(makeClient());
        const trigger = screen.getByRole('button', { name: /Demo account, balance/i });
        expect(trigger).toHaveTextContent('DEMO10,000.25');
        expect(trigger).not.toHaveTextContent('DOT93152813');
        expect(trigger).not.toHaveTextContent('USD');
        expect(trigger.querySelector('.davies-acc__trigger-flag')).toBeNull();
        expect(trigger.querySelector('.davies-acc__trigger-id')).toBeNull();
        expect(trigger.querySelectorAll('.davies-acc__type')).toHaveLength(1);
    });

    it('shows only the balance for a real account and no DEMO badge', () => {
        setup(makeClient({ loginid: 'CR1234567', is_virtual: false, currency: 'USD', balance: 0 }));
        const trigger = screen.getByRole('button', { name: /Real account, balance/i });
        expect(trigger).toHaveTextContent('0.00');
        expect(trigger).not.toHaveTextContent('DEMO');
        expect(trigger).not.toHaveTextContent('REAL');
        expect(trigger).not.toHaveTextContent('CR1234567');
        expect(trigger).not.toHaveTextContent('USD');
        expect(trigger.querySelector('.davies-acc__type')).toBeNull();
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
        expect(screen.getByText('REAL ACCOUNT')).toBeInTheDocument();
        expect(screen.getByText('DEMO ACCOUNT')).toBeInTheDocument();
    });
});
