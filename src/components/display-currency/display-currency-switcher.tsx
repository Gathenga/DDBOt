import React from 'react';
import { observer } from 'mobx-react-lite';
import { createPortal } from 'react-dom';
import { useStore } from '@/hooks/useStore';
import { startDerivOAuthLogin } from '@/utils/deriv-oauth';
import {
    DISPLAY_CURRENCY_NAMES,
    DISPLAY_CURRENCY_SYMBOLS,
    setDisplayCurrency,
    type TDisplayCurrency,
    useDisplayCurrency,
} from '@/utils/display-currency';
import { convertWorkspaceStakes, getPreserveStakeValue, setPreserveStakeValue } from '@/utils/stake-currency';
import {
    currencyLabel,
    findAccountForCurrency,
    getAuthorizedAccounts,
    isTradingCurrency,
    switchTradingCurrency,
    TRADING_CURRENCIES,
    type TTradingCurrency,
} from '@/utils/trading-currency';
import CurrencyFlag from './currency-flag';
import './display-currency-switcher.scss';

type TDisplayCurrencySwitcherProps = {
    variant?: 'header' | 'inline' | 'compact';
    className?: string;
};

type TMenuStyle = {
    top?: number;
    bottom?: number;
    left: number;
    width: number;
    maxHeight: number;
};

const MENU_GAP = 8;
const VIEWPORT_MARGIN = 8;
const MOBILE_BREAKPOINT = 600;
const MENU_WIDTH = 300;

/**
 * Trading-currency picker.
 *
 * The four options map to real Deriv account currencies:
 * Cash (KES) = KES, USD, GBP and EUR. A choice is applied only by switching to
 * an authorized Deriv account in that currency. The app then refreshes the
 * balance, reconnects the trading socket to that account and updates the stake
 * currency. No exchange-rate calculation changes the account currency.
 *
 * The menu is rendered in a portal on document.body. A fixed menu inside the
 * header can be captured by glass-theme filters, transforms or overflow, which
 * made it open above the header or outside the screen on phones.
 */
const DisplayCurrencySwitcher = ({ variant = 'inline', className }: TDisplayCurrencySwitcherProps) => {
    const store = useStore();
    const client = store?.client;
    const bot_running = !!store?.run_panel?.is_stop_button_visible;
    const { currency: display_currency, rates, loading, error } = useDisplayCurrency();
    const [is_open, setOpen] = React.useState(false);
    const [is_sheet, setIsSheet] = React.useState(
        () => typeof window !== 'undefined' && window.innerWidth <= MOBILE_BREAKPOINT
    );
    const [menu_style, setMenuStyle] = React.useState<TMenuStyle | null>(null);
    const [message, setMessage] = React.useState('');
    const [busy_code, setBusyCode] = React.useState('');
    const [connect_code, setConnectCode] = React.useState<TTradingCurrency | null>(null);
    const [preserve, setPreserve] = React.useState(() => getPreserveStakeValue());
    const root_ref = React.useRef<HTMLDivElement>(null);
    const button_ref = React.useRef<HTMLButtonElement>(null);
    const menu_ref = React.useRef<HTMLUListElement>(null);
    const menu_id = `dcs-menu-${React.useId().replace(/:/g, '')}`;

    const logged_in = !!client?.is_logged_in && !!client?.loginid;
    const account_currency = String(client?.currency || '').toUpperCase();
    const active_trading_currency: TTradingCurrency | '' =
        logged_in && isTradingCurrency(account_currency) ? (account_currency as TTradingCurrency) : '';
    // Show the real trading currency when signed in. A stored display
    // preference is used only while signed out.
    const shown_currency: TDisplayCurrency = active_trading_currency || display_currency;
    const display_differs = !!logged_in && !!active_trading_currency && display_currency !== active_trading_currency;

    const accounts = getAuthorizedAccounts(client);
    const active_account = accounts.find(account => account.loginid === client?.loginid);

    // Keep the saved display preference equal to the real account currency.
    // A saved KES preference must never stay active while the Deriv account is USD.
    React.useEffect(() => {
        if (logged_in && active_trading_currency && display_currency !== active_trading_currency) {
            setDisplayCurrency(active_trading_currency);
        }
    }, [logged_in, active_trading_currency, display_currency]);

    const update_position = React.useCallback(() => {
        const trigger = button_ref.current;
        if (!trigger) return;

        const mobile_sheet = window.innerWidth <= MOBILE_BREAKPOINT;
        setIsSheet(mobile_sheet);
        if (mobile_sheet) {
            setMenuStyle(null);
            return;
        }

        const rect = trigger.getBoundingClientRect();
        const viewport_width = document.documentElement.clientWidth || window.innerWidth;
        const viewport_height = window.innerHeight;
        const width = Math.min(MENU_WIDTH, viewport_width - VIEWPORT_MARGIN * 2);
        const left = Math.min(
            Math.max(VIEWPORT_MARGIN, rect.right - width),
            Math.max(VIEWPORT_MARGIN, viewport_width - width - VIEWPORT_MARGIN)
        );
        const space_below = viewport_height - rect.bottom - MENU_GAP - VIEWPORT_MARGIN;
        const space_above = rect.top - MENU_GAP - VIEWPORT_MARGIN;
        const menu_height = menu_ref.current?.scrollHeight ?? 420;
        const open_below = space_below >= Math.min(menu_height, 220) || space_below >= space_above;
        const max_height = Math.max(
            140,
            Math.min(open_below ? space_below : space_above, menu_height, viewport_height - 16)
        );

        if (open_below) {
            setMenuStyle({ top: rect.bottom + MENU_GAP, left, width, maxHeight: max_height });
        } else {
            setMenuStyle({ bottom: viewport_height - rect.top + MENU_GAP, left, width, maxHeight: max_height });
        }
    }, []);

    React.useLayoutEffect(() => {
        if (!is_open) return;
        update_position();
        window.addEventListener('resize', update_position);
        window.addEventListener('scroll', update_position, true);
        window.visualViewport?.addEventListener('resize', update_position);
        return () => {
            window.removeEventListener('resize', update_position);
            window.removeEventListener('scroll', update_position, true);
            window.visualViewport?.removeEventListener('resize', update_position);
        };
    }, [is_open, update_position]);

    React.useEffect(() => {
        if (!is_open) return;
        const on_pointer = (event: MouseEvent | TouchEvent) => {
            const target = event.target as Node | null;
            const inside_trigger = !!root_ref.current && !!target && root_ref.current.contains(target);
            const inside_menu = !!menu_ref.current && !!target && menu_ref.current.contains(target);
            if (!inside_trigger && !inside_menu) setOpen(false);
        };
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                button_ref.current?.focus();
            }
        };
        document.addEventListener('mousedown', on_pointer);
        document.addEventListener('touchstart', on_pointer, { passive: true });
        document.addEventListener('keydown', on_key);
        return () => {
            document.removeEventListener('mousedown', on_pointer);
            document.removeEventListener('touchstart', on_pointer);
            document.removeEventListener('keydown', on_key);
        };
    }, [is_open]);

    // Prevent the page behind the mobile sheet from scrolling.
    React.useEffect(() => {
        if (!is_open || !is_sheet) return;
        const body = document.body;
        const html = document.documentElement;
        const previous_body_overflow = body.style.overflow;
        const previous_html_overflow = html.style.overflow;
        body.style.overflow = 'hidden';
        html.style.overflow = 'hidden';
        return () => {
            body.style.overflow = previous_body_overflow;
            html.style.overflow = previous_html_overflow;
        };
    }, [is_open, is_sheet]);

    const toggle_open = () => {
        setMessage('');
        setOpen(open => !open);
    };

    const connect_currency = async (code: TTradingCurrency) => {
        setMessage('');
        setConnectCode(code);
        try {
            // The Deriv sign-in page selects or creates an account in this currency.
            await startDerivOAuthLogin({ account: code });
        } catch (error) {
            setConnectCode(null);
            setMessage(error instanceof Error ? error.message : 'Could not start the Deriv sign-in.');
        }
    };

    const select_currency = async (code: TTradingCurrency) => {
        if (busy_code) return;
        setMessage('');
        setConnectCode(null);

        if (!logged_in) {
            setMessage(`Sign in with Deriv first. ${currencyLabel(code)} needs an authorized Deriv ${code} account.`);
            setConnectCode(code);
            return;
        }

        // The trading account already uses this currency. Only make the
        // display follow it; no trade or stake changes.
        if (active_trading_currency === code) {
            setOpen(false);
            button_ref.current?.focus();
            return;
        }

        const previous_currency = (active_trading_currency || display_currency) as string;
        setBusyCode(code);
        try {
            const result = await switchTradingCurrency(code, { client, bot_running });
            if (!result.ok) {
                setMessage(result.message);
                if (result.reason === 'no_account') setConnectCode(code);
                return;
            }

            if (preserve && previous_currency && previous_currency !== code) {
                const conversion = convertWorkspaceStakes(previous_currency, code, rates?.per_usd ?? null);
                if (conversion.error) {
                    setMessage(conversion.error);
                    return;
                }
                if (conversion.converted > 0 || conversion.skipped.length > 0) {
                    const skipped_note =
                        conversion.skipped.length > 0
                            ? ` ${conversion.skipped.length} formula-based value(s) were left unchanged.`
                            : '';
                    setMessage(
                        `Switched to ${currencyLabel(code)}. Converted ${conversion.converted} stake value(s) from ${previous_currency} to ${code}.${skipped_note}`
                    );
                }
            }
            setOpen(false);
            button_ref.current?.focus();
        } finally {
            setBusyCode('');
        }
    };

    const source_label = rates?.source ? rates.source.replace(/^Cached rate \(?|\)$/g, '') : '';
    const rate_ready =
        !!rates?.per_usd && TRADING_CURRENCIES.every(code => code === 'USD' || Number(rates.per_usd?.[code]) > 0);
    const rate_text =
        loading && !rates
            ? 'Loading live exchange rates'
            : error && !rates
              ? 'Exchange rate is temporarily unavailable. The rate is retried automatically.'
              : rates
                ? `${rates.cached ? 'Cached rate' : 'Live rates'}: ${source_label}${
                      rates.updated_at ? ` · updated ${new Date(rates.updated_at).toLocaleString()}` : ''
                  }`
                : 'Live rates are used only to convert a stake value when you choose to preserve it.';
    const dot_class = loading && !rates ? 'is-loading' : rates && rate_ready ? 'is-ready' : 'is-waiting';

    const availability_text = (code: TTradingCurrency) => {
        if (!logged_in) return 'Sign in to check your Deriv accounts';
        const account = findAccountForCurrency(accounts, code, active_account?.is_virtual);
        if (!account) return 'No authorized Deriv account in this currency';
        const type = account.is_virtual ? 'Demo' : 'Real';
        const active = active_trading_currency === code;
        return `${type} ${account.loginid}${active ? ' · connected' : ''}`;
    };

    const menu = is_open ? (
        <>
            {is_sheet && (
                <div className='dcs__scrim' data-testid='dcs-scrim' aria-hidden='true' onClick={() => setOpen(false)} />
            )}
            <ul
                ref={menu_ref}
                id={menu_id}
                className={`dcs__menu${is_sheet ? ' dcs__menu--sheet' : ''}`}
                style={!is_sheet && menu_style ? menu_style : undefined}
                role='listbox'
                aria-label='Trading currency'
                data-testid='dcs-menu'
            >
                <li className='dcs__menu-head' role='presentation'>
                    <strong>Trading currency</strong>
                    <small>
                        {logged_in
                            ? `${client?.is_virtual ? 'Demo' : 'Real'} account ${client?.loginid} · ${account_currency || '—'}`
                            : 'Sign in with Deriv to use your account currency.'}
                    </small>
                </li>

                {TRADING_CURRENCIES.map(code => {
                    const selected = shown_currency === code;
                    const available = !!findAccountForCurrency(accounts, code, active_account?.is_virtual);
                    const busy = busy_code === code;
                    return (
                        <li key={code} role='none'>
                            <button
                                type='button'
                                role='option'
                                aria-selected={selected}
                                aria-disabled={!logged_in || !available || !!busy_code}
                                className={`dcs__option${selected ? ' is-selected' : ''}${
                                    logged_in && !available ? ' is-unavailable' : ''
                                }`}
                                data-testid={`dcs-option-${code}`}
                                onClick={() => void select_currency(code)}
                            >
                                <span className='dcs__flag dcs__flag--option' aria-hidden='true'>
                                    <CurrencyFlag code={code} className='dcs__flag-svg' />
                                </span>
                                <span className='dcs__option-text'>
                                    <strong>
                                        {code === 'KES' ? 'Cash (KES)' : `${DISPLAY_CURRENCY_SYMBOLS[code]} ${code}`}
                                    </strong>
                                    <small>
                                        {DISPLAY_CURRENCY_NAMES[code]} · {busy ? 'Switching…' : availability_text(code)}
                                    </small>
                                </span>
                                {selected && (
                                    <span className='dcs__check' aria-hidden='true'>
                                        ✓
                                    </span>
                                )}
                            </button>
                        </li>
                    );
                })}

                {message && (
                    <li className='dcs__menu-message' role='alert'>
                        {message}
                        {connect_code && (
                            <button
                                type='button'
                                className='dcs__connect'
                                onClick={() => void connect_currency(connect_code)}
                                disabled={busy_code !== ''}
                                data-testid={`dcs-connect-${connect_code}`}
                            >
                                Connect or authorize a Deriv {connect_code} account
                            </button>
                        )}
                    </li>
                )}

                <li className='dcs__menu-option-row' role='presentation'>
                    <label className='dcs__preserve'>
                        <input
                            type='checkbox'
                            checked={preserve}
                            onChange={event => {
                                setPreserve(event.target.checked);
                                setPreserveStakeValue(event.target.checked);
                            }}
                        />
                        <span>
                            <strong>Keep the same stake value</strong>
                            <small>
                                Convert the bot stake and risk amounts with the live rate when you switch currency.
                            </small>
                        </span>
                    </label>
                </li>

                <li className='dcs__menu-note' role='presentation'>
                    <span className='dcs__rate-line'>
                        <span className={`dcs__dot ${dot_class}`} aria-hidden='true' /> {rate_text}
                    </span>
                    {display_differs && (
                        <span className='dcs__display-note'>
                            Account currency is {active_trading_currency}. Display is {display_currency} (converted view
                            only; stakes and trades stay in {active_trading_currency}).
                        </span>
                    )}
                    {bot_running && (
                        <span className='dcs__display-note'>Stop the bot before you change the trading currency.</span>
                    )}
                </li>
            </ul>
        </>
    ) : null;

    const button_title = logged_in
        ? `Trading currency: ${shown_currency}${shown_currency === 'KES' ? ' (Cash)' : ''}, ${
              client?.is_virtual ? 'demo' : 'real'
          } account ${client?.loginid}. ${rate_text}`
        : `Currency: ${shown_currency}. ${rate_text}`;

    return (
        <div
            ref={root_ref}
            className={`dcs dcs--${variant}${className ? ` ${className}` : ''}`}
            data-currency={shown_currency}
            data-trading-currency={active_trading_currency || ''}
        >
            <button
                ref={button_ref}
                type='button'
                className='dcs__trigger'
                aria-haspopup='listbox'
                aria-expanded={is_open}
                aria-controls={is_open ? menu_id : undefined}
                aria-label={button_title}
                title={button_title}
                onClick={toggle_open}
                onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}
            >
                <span className='dcs__flag' aria-hidden='true'>
                    <CurrencyFlag code={shown_currency} className='dcs__flag-svg' />
                </span>
                <span className='dcs__code'>{shown_currency}</span>
                <span className={`dcs__dot ${dot_class}`} aria-hidden='true' />
                <svg className='dcs__chevron' viewBox='0 0 12 8' width='10' height='7' aria-hidden='true'>
                    <path
                        d='M1 1.5 6 6.5l5-5'
                        fill='none'
                        stroke='currentColor'
                        strokeWidth='1.8'
                        strokeLinecap='round'
                        strokeLinejoin='round'
                    />
                </svg>
            </button>

            {menu && typeof document !== 'undefined' ? createPortal(menu, document.body) : null}
        </div>
    );
};

export default observer(DisplayCurrencySwitcher);
