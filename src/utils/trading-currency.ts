/**
 * Currency helpers.
 *
 * Cash (KES), USD, GBP and EUR are the four supported DISPLAY currencies. The
 * display currency converts amounts on screen only. It never selects, switches
 * or authorizes a Deriv account, and it never changes a stake or a trade.
 * Deriv account management lives in the account menu.
 */
import { getOAuthSession, type TDerivOAuthAccount } from './deriv-oauth';
import type { TDisplayCurrency } from './display-currency';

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
};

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

/** Read-only lookup used by account screens. It never switches an account. */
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
