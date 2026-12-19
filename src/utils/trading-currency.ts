/**
 * Trading-currency helpers.
 *
 * The four supported options map to real Deriv account currencies:
 *   Cash (KES) -> KES, USD -> USD, GBP -> GBP, EUR -> EUR
 *
 * A currency is only selected when an authorized Deriv account in that
 * currency really exists. The app then switches to that account through the
 * same OAuth account list and one-time-password socket that the account menu
 * uses. No exchange-rate calculation ever changes the account currency.
 */
import { api_base } from '@/external/bot-skeleton';
import { getOAuthSession, refreshOAuthAccounts, setActiveOAuthAccount, type TDerivOAuthAccount } from './deriv-oauth';
import { setDisplayCurrency, type TDisplayCurrency } from './display-currency';
import { getOAuthConfig } from './oauth-config';

export const TRADING_CURRENCIES: TDisplayCurrency[] = ['KES', 'USD', 'GBP', 'EUR'];

export type TTradingCurrency = TDisplayCurrency;

export type TAuthorizedAccount = {
    loginid: string;
    currency: string;
    is_virtual: boolean;
    balance: number;
    status: string;
};

type TClientLike = {
    is_logged_in?: boolean;
    loginid?: string;
    currency?: string;
    balance?: number | string;
    is_virtual?: boolean;
    account_list?: Array<{
        loginid: string;
        currency?: string;
        is_virtual?: number | boolean;
        balance?: number | string;
        status?: string;
        is_disabled?: number | boolean;
    }>;
    accounts?: Record<
        string,
        {
            loginid: string;
            currency?: string;
            is_virtual?: number | boolean;
            balance?: number | string;
            status?: string;
            is_disabled?: number | boolean;
        }
    >;
    setLoginId?: (loginid: string) => void;
    setCurrency?: (currency: string) => void;
    setBalance?: (balance: string) => void;
    setIsLoggedIn?: (is_logged_in: boolean) => void;
};

export type TCurrencySwitchResult =
    | {
          ok: true;
          loginid: string;
          currency: TTradingCurrency;
          is_virtual: boolean;
          balance: number;
          already_active: boolean;
      }
    | { ok: false; reason: 'not_logged_in' | 'no_account' | 'bot_running' | 'switch_failed'; message: string };

export const isTradingCurrency = (value: unknown): value is TTradingCurrency =>
    typeof value === 'string' && (TRADING_CURRENCIES as string[]).includes(value.toUpperCase());

export const currencyLabel = (currency: string): string => {
    const code = String(currency || '').toUpperCase();
    return code === 'KES' ? 'Cash (KES)' : code || '—';
};

/** All authorized Deriv accounts, with their real native currencies and balances. */
export const getAuthorizedAccounts = (client?: TClientLike | null): TAuthorizedAccount[] => {
    const session = getOAuthSession();
    if (session?.accounts?.length) {
        return session.accounts.map((account: TDerivOAuthAccount) => ({
            loginid: account.account_id,
            currency: String(account.currency || '').toUpperCase(),
            is_virtual:
                account.account_type === 'demo' ||
                account.account_type === 'virtual' ||
                /^VR/i.test(String(account.account_id ?? '')),
            balance: Number(account.balance) || 0,
            status: String(account.status || 'active'),
        }));
    }

    const legacy = client?.account_list?.length ? client.account_list : Object.values(client?.accounts ?? {});
    return legacy
        .filter(account => !account.is_disabled)
        .map(account => ({
            loginid: account.loginid,
            currency: String(account.currency || '').toUpperCase(),
            is_virtual: !!account.is_virtual,
            balance: Number(account.balance) || 0,
            status: String(account.status || 'active'),
        }));
};

/**
 * Find the authorized account for one of the four currencies. The current
 * account type (demo or real) wins first, so a demo user is not moved to a
 * real account by accident. If only the other type exists, it is returned and
 * the selector shows its DEMO or REAL badge.
 */
export const findAccountForCurrency = (
    accounts: TAuthorizedAccount[],
    currency: TTradingCurrency,
    prefer_virtual?: boolean
): TAuthorizedAccount | null => {
    const code = String(currency || '').toUpperCase();
    const matches = (accounts ?? []).filter(account => account.currency === code && account.status !== 'disabled');
    if (matches.length === 0) return null;
    const rank = (account: TAuthorizedAccount) => {
        let score = 0;
        if (typeof prefer_virtual === 'boolean' && account.is_virtual === prefer_virtual) score += 4;
        if (account.status !== 'disabled') score += 2;
        if (account.is_virtual) score += 1;
        return -score;
    };
    return [...matches].sort((a, b) => rank(a) - rank(b))[0];
};

const set_url_account = (is_demo_account: boolean, currency: string) => {
    if (typeof window === 'undefined') return;
    const account_param = is_demo_account ? 'demo' : currency;
    const search_params = new URLSearchParams(window.location.search);
    search_params.set('account', account_param);
    try {
        sessionStorage.setItem('query_param_currency', account_param);
    } catch {
        // The URL still works without storage.
    }
    window.history.pushState({}, '', `${window.location.pathname}?${search_params.toString()}`);
};

/**
 * Switch the app to the authorized Deriv account of the selected currency and
 * refresh the balance. The caller must pass the live client store.
 */
export const switchTradingCurrency = async (
    currency: TTradingCurrency,
    options: { client: TClientLike | null | undefined; bot_running?: boolean }
): Promise<TCurrencySwitchResult> => {
    const code = String(currency || '').toUpperCase() as TTradingCurrency;
    if (!isTradingCurrency(code)) {
        return {
            ok: false,
            reason: 'no_account',
            message: `${code || 'This currency'} is not a supported trading currency.`,
        };
    }
    const client = options.client;
    const label = currencyLabel(code);

    if (options.bot_running) {
        return {
            ok: false,
            reason: 'bot_running',
            message: 'Stop the bot before you change the trading currency. No stake was changed.',
        };
    }

    if (!client?.is_logged_in || !client?.loginid) {
        return {
            ok: false,
            reason: 'not_logged_in',
            message: `Sign in with Deriv first. ${label} needs an authorized Deriv ${code} account.`,
        };
    }

    const is_legacy = getOAuthConfig().is_legacy_app;

    // Read the account list from Deriv again so the balance and currency are current.
    if (!is_legacy) {
        await refreshOAuthAccounts();
    }

    const accounts = getAuthorizedAccounts(client);
    const active = accounts.find(account => account.loginid === client.loginid);
    const target = findAccountForCurrency(accounts, code, active ? active.is_virtual : client.is_virtual);
    if (!target) {
        const other_types = accounts.filter(account => account.currency === code);
        const detail =
            other_types.length > 0
                ? ` Only a ${other_types[0].is_virtual ? 'demo' : 'real'} ${code} account is authorized; switch account type first.`
                : '';
        const available = Array.from(new Set(accounts.map(account => account.currency).filter(Boolean)));
        const available_text = available.length ? ` Your authorized account currencies: ${available.join(', ')}.` : '';
        return {
            ok: false,
            reason: 'no_account',
            message: `No authorized Deriv account in ${label} was found. Your active account stays on ${String(client.currency || 'USD').toUpperCase()}.${available_text} Connect or create a Deriv ${code} account, then sign in again.${detail}`,
        };
    }

    if (target.loginid === client.loginid && String(client.currency || '').toUpperCase() === code) {
        setDisplayCurrency(code);
        return {
            ok: true,
            loginid: target.loginid,
            currency: code,
            is_virtual: target.is_virtual,
            balance: target.balance,
            already_active: true,
        };
    }

    const previous = {
        loginid: String(client.loginid || ''),
        currency: String(client.currency || ''),
        balance: String(client.balance ?? ''),
        is_virtual: !!client.is_virtual,
        oauth_account_id: getOAuthSession()?.active_account_id || '',
    };

    const apply_client = () => {
        if (client.setLoginId) client.setLoginId(target.loginid);
        else client.loginid = target.loginid;
        if (client.setCurrency) client.setCurrency(target.currency);
        else client.currency = target.currency;
        if (client.setBalance) client.setBalance(String(target.balance));
        if (typeof client.is_logged_in === 'boolean' && !client.is_logged_in) {
            if (client.setIsLoggedIn) client.setIsLoggedIn(true);
            else client.is_logged_in = true;
        }
    };

    const restore_previous = () => {
        if (previous.oauth_account_id) setActiveOAuthAccount(previous.oauth_account_id);
        if (client.setLoginId && previous.loginid) client.setLoginId(previous.loginid);
        if (client.setCurrency && previous.currency) client.setCurrency(previous.currency);
        if (client.setBalance && previous.balance !== '') client.setBalance(previous.balance);
        void api_base.init(true).catch(() => undefined);
    };

    try {
        if (!is_legacy) {
            const next = setActiveOAuthAccount(target.loginid);
            if (!next) {
                return {
                    ok: false,
                    reason: 'no_account',
                    message: 'This account is not in the current Deriv session. Sign in with Deriv again.',
                };
            }
            apply_client();
            // The OTP socket is closed and reopened for the new account. The
            // balance and transaction streams then belong to that account only.
            await api_base.init(true);
        } else {
            const account_list = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
            const token = account_list[target.loginid];
            if (!token) {
                return {
                    ok: false,
                    reason: 'no_account',
                    message: 'This account has no stored Deriv token. Sign in with Deriv again.',
                };
            }
            localStorage.setItem('authToken', token);
            localStorage.setItem('active_loginid', target.loginid);
            apply_client();
            await api_base?.init(true);
        }

        // Do not move the selector or the URL until the trading socket for the
        // new account is really open. A failed OTP connection must not look
        // like a successful account switch.
        const status_message = String((api_base as unknown as { options_status_message?: string }).options_status_message || '');
        if (!api_base.api || status_message) {
            restore_previous();
            return {
                ok: false,
                reason: 'switch_failed',
                message: `The app could not open a trading connection for ${label}. The previous account stays active.${status_message ? ` ${status_message}` : ''}`,
            };
        }
        setDisplayCurrency(code);
        set_url_account(target.is_virtual, target.currency);
    } catch {
        restore_previous();
        return {
            ok: false,
            reason: 'switch_failed',
            message: `The app could not switch to the ${label} account. The previous account stays active. Press refresh in the account menu and try again.`,
        };
    }

    return {
        ok: true,
        loginid: target.loginid,
        currency: code,
        is_virtual: target.is_virtual,
        balance: target.balance,
        already_active: false,
    };
};
