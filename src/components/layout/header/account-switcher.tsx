import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { CurrencyIcon } from '@/components/currency/currency-icon';
import CurrencyFlag from '@/components/display-currency/currency-flag';
import { getDecimalPlaces } from '@/components/shared';
import { api_base } from '@/external/bot-skeleton';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useOauth2 } from '@/hooks/auth/useOauth2';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import {
    refreshOAuthAccounts,
    setActiveOAuthAccount,
    startDerivOAuthLogin,
    type TDerivOAuthSession,
} from '@/utils/deriv-oauth';
import { buildOAuthAllAccountsBalance } from '@/utils/deriv-options';
import {
    convertAmount,
    DISPLAY_CURRENCY_SYMBOLS,
    formatDisplayAmount,
    formatDisplayBalanceNumber,
    setDisplayCurrency,
    useDisplayCurrency,
} from '@/utils/display-currency';
import { getOAuthConfig } from '@/utils/oauth-config';
import { localize } from '@deriv-com/translations';
import { TAccountSwitcher } from './common/types';
import './account-switcher.scss';
import './davies-account-switcher.scss';

type TAccountRow = {
    loginid: string;
    is_virtual: boolean;
    currency: string;
    balance: number;
    is_active: boolean;
};

const CURRENCY_FLAGS: Record<string, string> = {
    USD: '🇺🇸',
    EUR: '🇪🇺',
    GBP: '🇬🇧',
    AUD: '🇦🇺',
    CAD: '🇨🇦',
    JPY: '🇯🇵',
    BTC: '₿',
    ETH: 'Ξ',
};

const FLAG_CURRENCIES = ['USD', 'GBP', 'KES', 'EUR'];
const hasSvgFlag = (currency: string) => FLAG_CURRENCIES.includes(currency.toUpperCase());

const formatNative = (value: number, currency: string): string => {
    if (!Number.isFinite(value)) return `0.00 ${currency}`;
    let decimals = 2;
    try {
        decimals = Math.max(2, Math.min(8, getDecimalPlaces(currency)));
    } catch {
        decimals = 2;
    }
    return `${value.toLocaleString(undefined, { minimumFractionDigits: decimals, maximumFractionDigits: decimals })} ${currency}`;
};

const AccountSection = ({
    title,
    tone,
    rows,
    active_id,
    connection_open,
    disabled,
    busy_id,
    on_select,
    empty_text,
    action,
}: {
    title: string;
    tone: 'real' | 'demo';
    rows: TAccountRow[];
    active_id: string;
    connection_open: boolean;
    disabled: boolean;
    busy_id: string;
    on_select: (loginid: string) => void;
    empty_text?: string;
    action?: React.ReactNode;
}) => (
    <section className={`davies-acc__section davies-acc__section--${tone}`} aria-label={title}>
        <header className='davies-acc__section-head'>
            <span className={`davies-acc__dot davies-acc__dot--${tone}`} aria-hidden='true' />
            <span>{title}</span>
            <span className='davies-acc__section-count'>{rows.length}</span>
        </header>
        {rows.length === 0 && (
            <div className='davies-acc__empty'>
                <p>{empty_text ?? localize('No account in this Deriv session.')}</p>
                {action}
            </div>
        )}
        {rows.map(row => {
            const selected = row.loginid === active_id;
            const connected = selected && connection_open;
            const busy = busy_id === row.loginid;
            return (
                <button
                    key={row.loginid}
                    type='button'
                    role='menuitemradio'
                    aria-checked={selected}
                    aria-label={`${title} ${row.loginid}, ${formatNative(row.balance, row.currency)}${selected ? ', selected' : ''}`}
                    className={`davies-acc__item${selected ? ' is-selected' : ''}`}
                    disabled={disabled || busy}
                    onClick={() => on_select(row.loginid)}
                >
                    <span className='davies-acc__flag' aria-hidden='true'>
                        <CurrencyIcon currency={row.currency.toLowerCase()} isVirtual={row.is_virtual} />
                    </span>
                    <span className='davies-acc__item-main'>
                        <span className='davies-acc__id'>{row.loginid}</span>
                        <span className='davies-acc__meta'>
                            <span className='davies-acc__currency'>
                                {hasSvgFlag(row.currency) ? (
                                    <CurrencyFlag
                                        code={row.currency}
                                        className='davies-acc__inline-flag'
                                        title={`${row.currency} flag`}
                                    />
                                ) : (
                                    <>{CURRENCY_FLAGS[row.currency.toUpperCase()] ?? ''} </>
                                )}{' '}
                                {row.currency}
                            </span>
                            <span
                                className={`davies-acc__status ${connected ? 'is-connected' : selected ? 'is-connecting' : ''}`}
                            >
                                <i aria-hidden='true' />
                                {busy
                                    ? localize('Switching…')
                                    : connected
                                      ? localize('Connected')
                                      : selected
                                        ? localize('Connecting')
                                        : localize('Available')}
                            </span>
                        </span>
                    </span>
                    <span className='davies-acc__item-balance'>
                        <strong>{formatNative(row.balance, row.currency)}</strong>
                        {selected && <em>{localize('Selected')}</em>}
                    </span>
                </button>
            );
        })}
    </section>
);

const AccountSwitcher = observer(({ activeAccount }: TAccountSwitcher) => {
    const { client, run_panel } = useStore();
    const { connectionStatus } = useApiBase();
    const [is_open, setOpen] = useState(false);
    const [busy_id, setBusyId] = useState('');
    const [refreshing, setRefreshing] = useState(false);
    const [message, setMessage] = useState('');
    const { currency: display_currency, rates } = useDisplayCurrency();
    const wrap_ref = useRef<HTMLDivElement>(null);
    const oauth = getOAuthConfig();
    const connection_open = connectionStatus === CONNECTION_STATUS.OPENED;
    const switching_disabled = run_panel?.is_stop_button_visible;

    const { oAuthLogout } = useOauth2({ handleLogout: async () => client.logout(), client });

    const active_id = client.loginid || activeAccount?.loginid || '';
    const active_row = client.accounts?.[active_id];
    const is_virtual = active_row ? !!active_row.is_virtual : !!client.is_virtual;
    const trigger_currency = String(
        client.currency || active_row?.currency || activeAccount?.currency || 'USD'
    ).toUpperCase();
    const trigger_balance = Number(
        client.all_accounts_balance?.accounts?.[active_id]?.balance ?? client.balance ?? activeAccount?.balance ?? 0
    );
    // The top-right balance follows the selected display currency. The
    // converted value is for display only; trades keep the native currency.
    const converted_trigger_balance =
        display_currency !== trigger_currency
            ? convertAmount(trigger_balance, trigger_currency, display_currency, rates?.per_usd ?? null)
            : null;
    const native_balance_text = formatNative(trigger_balance, trigger_currency);
    const display_balance_text =
        converted_trigger_balance !== null
            ? `${DISPLAY_CURRENCY_SYMBOLS[display_currency]}${formatDisplayBalanceNumber(converted_trigger_balance)}`
            : null;
    const trigger_balance_aria = display_balance_text
        ? `${native_balance_text} (shown as ${formatDisplayAmount(converted_trigger_balance as number, display_currency)} ${display_currency}, display only)`
        : native_balance_text;

    const rows = useMemo<TAccountRow[]>(() => {
        const source = client.account_list?.length ? client.account_list : Object.values(client.accounts ?? {});
        return source.map(account => {
            const entry = account as unknown as { balance?: number };
            const balance = client.all_accounts_balance?.accounts?.[account.loginid]?.balance ?? entry.balance ?? 0;
            return {
                loginid: account.loginid,
                is_virtual: !!account.is_virtual,
                currency: String(account.currency || 'USD').toUpperCase(),
                balance: Number(balance),
                is_active: account.loginid === active_id,
            };
        });
    }, [client.account_list, client.accounts, client.all_accounts_balance?.accounts, active_id]);

    const real_rows = useMemo(
        () => rows.filter(row => !row.is_virtual).sort((a, b) => a.currency.localeCompare(b.currency)),
        [rows]
    );
    const demo_rows = useMemo(() => rows.filter(row => row.is_virtual), [rows]);

    const refreshAccounts = useCallback(async () => {
        if (oauth.is_legacy_app) return;
        setRefreshing(true);
        try {
            const session: TDerivOAuthSession | null = await refreshOAuthAccounts();
            if (session) {
                client.setAllAccountsBalance(buildOAuthAllAccountsBalance(session) as never);
                if (session.active_account_id) client.setLoginId(session.active_account_id);
                if (api_base.api) api_base.applyOAuthAccount(session);
            }
        } finally {
            setRefreshing(false);
        }
    }, [client, oauth.is_legacy_app]);

    useEffect(() => {
        if (!is_open) return;
        void refreshAccounts();
        const on_pointer = (event: MouseEvent) => {
            if (wrap_ref.current && !wrap_ref.current.contains(event.target as Node)) setOpen(false);
        };
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpen(false);
        };
        document.addEventListener('mousedown', on_pointer);
        document.addEventListener('keydown', on_key);
        return () => {
            document.removeEventListener('mousedown', on_pointer);
            document.removeEventListener('keydown', on_key);
        };
    }, [is_open, refreshAccounts]);

    const set_url_account = (is_demo_account: boolean, currency: string) => {
        const account_param = is_demo_account ? 'demo' : currency;
        const search_params = new URLSearchParams(window.location.search);
        search_params.set('account', account_param);
        try {
            sessionStorage.setItem('query_param_currency', account_param);
        } catch {
            // URL state still works without storage.
        }
        window.history.pushState({}, '', `${window.location.pathname}?${search_params.toString()}`);
    };

    const switchAccount = async (loginid: string) => {
        if (loginid === active_id || switching_disabled || busy_id) return;
        const row = rows.find(item => item.loginid === loginid);
        setMessage('');
        if (!oauth.is_legacy_app) {
            const next = setActiveOAuthAccount(loginid);
            if (!next) {
                setMessage(localize('This account is not in the current Deriv session. Sign in with Deriv again.'));
                return;
            }
            setBusyId(loginid);
            try {
                // Update the header at once, then move the trading socket to
                // the new account with its own one-time-password connection.
                client.setLoginId(loginid);
                if (row) {
                    client.setCurrency(row.currency);
                    client.setBalance(String(row.balance));
                    set_url_account(row.is_virtual, row.currency);
                    // The account menu is a trading-account switch. Keep the
                    // selector and the display currency on that same currency.
                    if (['USD', 'GBP', 'KES', 'EUR'].includes(row.currency)) {
                        setDisplayCurrency(row.currency as 'USD' | 'GBP' | 'KES' | 'EUR');
                    }
                }
                setOpen(false);
                await api_base.init(true);
            } catch {
                setMessage(localize('The account switch did not complete. Press refresh and try again.'));
            } finally {
                setBusyId('');
            }
            return;
        }

        // Legacy app flow (numeric app id, stored account tokens).
        const account_list = JSON.parse(localStorage.getItem('accountsList') ?? '{}');
        const token = account_list[loginid];
        if (!token) return;
        localStorage.setItem('authToken', token);
        localStorage.setItem('active_loginid', loginid);
        setOpen(false);
        if (row) {
            client.setCurrency(row.currency);
            client.setBalance(String(row.balance));
            set_url_account(row.is_virtual, row.currency);
            if (['USD', 'GBP', 'KES', 'EUR'].includes(row.currency)) {
                setDisplayCurrency(row.currency as 'USD' | 'GBP' | 'KES' | 'EUR');
            }
        }
        await api_base?.init(true);
    };

    const authorize_real = async () => {
        setMessage('');
        try {
            await startDerivOAuthLogin({ account: 'real' });
        } catch (error) {
            setMessage(error instanceof Error ? error.message : localize('Could not start the Deriv sign-in.'));
        }
    };

    return (
        <div className='davies-acc' ref={wrap_ref}>
            <button
                type='button'
                className={`davies-acc__trigger${is_open ? ' is-open' : ''} ${is_virtual ? 'is-demo' : 'is-real'}`}
                aria-haspopup='menu'
                aria-expanded={is_open}
                aria-label={`${is_virtual ? 'Demo' : 'Real'} account ${active_id || ''}, ${trigger_balance_aria} in account currency ${trigger_currency}. Open account selector.`}
                title={`Account currency: ${trigger_currency}. ${trigger_balance_aria}`}
                onClick={() => setOpen(open => !open)}
                disabled={!activeAccount && !active_id}
            >
                <span className={`davies-acc__type ${is_virtual ? 'is-demo' : 'is-real'}`}>
                    {is_virtual ? localize('DEMO') : localize('REAL')}
                </span>
                <span className='davies-acc__trigger-flag' aria-hidden='true'>
                    {hasSvgFlag(display_currency) ? (
                        <CurrencyFlag code={display_currency} className='davies-acc__trigger-flag-svg' />
                    ) : (
                        <CurrencyIcon currency={trigger_currency.toLowerCase()} isVirtual={is_virtual} />
                    )}
                </span>
                <span className='davies-acc__trigger-id'>
                    <span className='davies-acc__id-short'>{active_id || '—'}</span>
                    <span className='davies-acc__id-currency'>{trigger_currency}</span>
                </span>
                <span className='davies-acc__trigger-balance' data-display-currency={display_currency}>
                    {display_balance_text ? (
                        <>
                            {display_balance_text}
                            <small>{display_currency}</small>
                        </>
                    ) : (
                        native_balance_text
                    )}
                </span>
                <span className='davies-acc__chevron' aria-hidden='true'>
                    ▾
                </span>
            </button>

            {is_open && (
                <div className='davies-acc__panel' role='menu' aria-label={localize('Account selector')}>
                    <div className='davies-acc__panel-head'>
                        <div>
                            <strong>{localize('Accounts')}</strong>
                            <span>{localize('Real and demo accounts in this Deriv session')}</span>
                        </div>
                        <button
                            type='button'
                            className='davies-acc__refresh'
                            onClick={() => void refreshAccounts()}
                            disabled={refreshing || oauth.is_legacy_app}
                            title={localize('Read the accounts and balances from Deriv again')}
                        >
                            {refreshing ? localize('Refreshing…') : localize('Refresh')}
                        </button>
                    </div>

                    {message && (
                        <p className='davies-acc__message' role='alert'>
                            {message}
                        </p>
                    )}

                    <AccountSection
                        title={localize('REAL ACCOUNT')}
                        tone='real'
                        rows={real_rows}
                        active_id={active_id}
                        connection_open={connection_open}
                        disabled={switching_disabled}
                        busy_id={busy_id}
                        on_select={loginid => void switchAccount(loginid)}
                        empty_text={localize(
                            'No real account is authorized in this Deriv session. Sign in with Deriv again and allow access to your real account.'
                        )}
                        action={
                            <button
                                type='button'
                                className='davies-acc__authorize'
                                onClick={() => void authorize_real()}
                            >
                                {localize('Authorize real account')}
                            </button>
                        }
                    />

                    <AccountSection
                        title={localize('DEMO ACCOUNT')}
                        tone='demo'
                        rows={demo_rows}
                        active_id={active_id}
                        connection_open={connection_open}
                        disabled={switching_disabled}
                        busy_id={busy_id}
                        on_select={loginid => void switchAccount(loginid)}
                        empty_text={localize('No demo account is in this Deriv session.')}
                    />

                    {switching_disabled && (
                        <p className='davies-acc__hint'>{localize('Stop the bot before you switch accounts.')}</p>
                    )}

                    <footer className='davies-acc__footer'>
                        <span className='davies-acc__conn'>
                            <i className={connection_open ? 'is-live' : 'is-off'} aria-hidden='true' />
                            {connection_open ? localize('Deriv connected') : localize('Deriv reconnecting')}
                        </span>
                        <button type='button' className='davies-acc__signout' onClick={() => void oAuthLogout()}>
                            {localize('Sign out')}
                        </button>
                    </footer>
                </div>
            )}
        </div>
    );
});

export default AccountSwitcher;
