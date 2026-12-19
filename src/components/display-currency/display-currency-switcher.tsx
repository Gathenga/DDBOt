import React from 'react';
import { observer } from 'mobx-react-lite';
import { createPortal } from 'react-dom';
import { useStore } from '@/hooks/useStore';
import {
    DISPLAY_CURRENCY_NAMES,
    DISPLAY_CURRENCY_SYMBOLS,
    DISPLAY_CURRENCIES,
    setDisplayCurrency,
    useDisplayCurrency,
    type TDisplayCurrency,
} from '@/utils/display-currency';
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
 * Display-currency picker.
 *
 * This is ONLY a frontend display converter. The four options are Cash (KES),
 * USD, GBP and EUR. A choice changes how amounts are shown on screen. It never
 * searches for a Deriv account, never switches the Deriv account, never opens a
 * new OTP connection and never changes a stake, trade or payout. Trades always
 * stay in the real Deriv account currency.
 *
 * The menu is rendered in a portal on document.body. A fixed menu inside the
 * header can be captured by glass-theme filters, transforms or overflow, which
 * made it open above the header or outside the screen on phones.
 */
const DisplayCurrencySwitcher = ({ variant = 'inline', className }: TDisplayCurrencySwitcherProps) => {
    const store = useStore();
    const client = store?.client;
    const { currency: display_currency, rates, loading, error } = useDisplayCurrency();
    const [is_open, setOpen] = React.useState(false);
    const [is_sheet, setIsSheet] = React.useState(
        () => typeof window !== 'undefined' && window.innerWidth <= MOBILE_BREAKPOINT
    );
    const [menu_style, setMenuStyle] = React.useState<TMenuStyle | null>(null);
    const root_ref = React.useRef<HTMLDivElement>(null);
    const button_ref = React.useRef<HTMLButtonElement>(null);
    const menu_ref = React.useRef<HTMLUListElement>(null);
    const menu_id = `dcs-menu-${React.useId().replace(/:/g, '')}`;

    const logged_in = !!client?.is_logged_in && !!client?.loginid;
    const account_currency = String(client?.currency || '').toUpperCase();
    const display_differs = logged_in && !!account_currency && display_currency !== account_currency;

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

    const select_currency = (code: TDisplayCurrency) => {
        setDisplayCurrency(code);
        setOpen(false);
        button_ref.current?.focus();
    };

    const source_label = rates?.source ? rates.source.replace(/^Cached rate \(?|\)$/g, '') : '';
    const rate_text =
        loading && !rates
            ? 'Loading live exchange rates'
            : error && !rates
              ? 'Exchange rate is temporarily unavailable. The rate is retried automatically.'
              : rates
                ? `${rates.cached ? 'Cached rate' : 'Live rates'}: ${source_label}${
                      rates.updated_at ? ` · updated ${new Date(rates.updated_at).toLocaleString()}` : ''
                  }`
                : 'Live rates load automatically for the display conversion.';
    const dot_class = loading && !rates ? 'is-loading' : rates ? 'is-ready' : 'is-waiting';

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
                aria-label='Display currency'
                data-testid='dcs-menu'
            >
                <li className='dcs__menu-head' role='presentation'>
                    <strong>Display currency</strong>
                    <small>
                        {logged_in
                            ? `Converts amounts on screen only. Your Deriv account and trades stay in ${account_currency || '—'}.`
                            : 'Converts amounts on screen only. It never changes a Deriv account.'}
                    </small>
                </li>

                {DISPLAY_CURRENCIES.map(code => {
                    const selected = display_currency === code;
                    return (
                        <li key={code} role='none'>
                            <button
                                type='button'
                                role='option'
                                aria-selected={selected}
                                className={`dcs__option${selected ? ' is-selected' : ''}`}
                                data-testid={`dcs-option-${code}`}
                                onClick={() => select_currency(code)}
                            >
                                <span className='dcs__flag dcs__flag--option' aria-hidden='true'>
                                    <CurrencyFlag code={code} className='dcs__flag-svg' />
                                </span>
                                <span className='dcs__option-text'>
                                    <strong>
                                        {code === 'KES' ? 'Cash (KES)' : `${DISPLAY_CURRENCY_SYMBOLS[code]} ${code}`}
                                    </strong>
                                    <small>{DISPLAY_CURRENCY_NAMES[code]} · convert displayed amounts</small>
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

                <li className='dcs__menu-note' role='presentation'>
                    <span className='dcs__rate-line'>
                        <span className={`dcs__dot ${dot_class}`} aria-hidden='true' /> {rate_text}
                    </span>
                    {display_differs && (
                        <span className='dcs__display-note'>
                            Displaying converted {display_currency}. The Deriv account, stakes and trades stay in{' '}
                            {account_currency}.
                        </span>
                    )}
                </li>
            </ul>
        </>
    ) : null;

    const button_title = `Display currency: ${display_currency}${
        display_currency === 'KES' ? ' (Cash)' : ''
    }. A display conversion only; it does not change the Deriv account. ${rate_text}`;

    return (
        <div
            ref={root_ref}
            className={`dcs dcs--${variant}${className ? ` ${className}` : ''}`}
            data-currency={display_currency}
            data-trading-currency={account_currency}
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
                onClick={() => setOpen(open => !open)}
                onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}
            >
                <span className='dcs__flag' aria-hidden='true'>
                    <CurrencyFlag code={display_currency} className='dcs__flag-svg' />
                </span>
                <span className='dcs__code'>{display_currency}</span>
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
