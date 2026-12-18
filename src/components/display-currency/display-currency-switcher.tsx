import React from 'react';
import {
    DISPLAY_CURRENCIES,
    DISPLAY_CURRENCY_NAMES,
    DISPLAY_CURRENCY_SYMBOLS,
    type TDisplayCurrency,
    useDisplayCurrency,
} from '@/utils/display-currency';
import CurrencyFlag from './currency-flag';
import './display-currency-switcher.scss';

type TDisplayCurrencySwitcherProps = {
    variant?: 'header' | 'inline' | 'compact';
    className?: string;
};

/**
 * Display-currency picker. It changes only the converted view amount.
 * The Deriv account currency and all trading stakes stay unchanged.
 */
const DisplayCurrencySwitcher = ({ variant = 'inline', className }: TDisplayCurrencySwitcherProps) => {
    const { currency, rates, loading, error, setCurrency } = useDisplayCurrency();
    const [is_open, setOpen] = React.useState(false);
    const root_ref = React.useRef<HTMLDivElement>(null);
    const button_ref = React.useRef<HTMLButtonElement>(null);

    React.useEffect(() => {
        if (!is_open) return;
        const on_pointer = (event: MouseEvent | TouchEvent) => {
            if (root_ref.current && !root_ref.current.contains(event.target as Node)) setOpen(false);
        };
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setOpen(false);
                button_ref.current?.focus();
            }
        };
        document.addEventListener('mousedown', on_pointer);
        document.addEventListener('touchstart', on_pointer);
        document.addEventListener('keydown', on_key);
        return () => {
            document.removeEventListener('mousedown', on_pointer);
            document.removeEventListener('touchstart', on_pointer);
            document.removeEventListener('keydown', on_key);
        };
    }, [is_open]);

    const select_currency = (code: TDisplayCurrency) => {
        setCurrency(code);
        setOpen(false);
        button_ref.current?.focus();
    };

    const rate_text = loading
        ? 'Loading live exchange rates'
        : error
          ? 'Exchange rate is temporarily unavailable. The rate is retried automatically.'
                      : rates?.source
              ? `${rates.cached ? 'Cached rate' : 'Live rates'}: ${rates.source.replace(/^Cached rate \(?|\)$/g, '')}${rates.updated_at ? ` · updated ${new Date(rates.updated_at).toLocaleString()}` : ''}`
              : 'Display only. Your account currency and stakes stay unchanged.';

    return (
        <div
            ref={root_ref}
            className={`dcs dcs--${variant}${className ? ` ${className}` : ''}`}
            data-currency={currency}
        >
            <button
                ref={button_ref}
                type='button'
                className='dcs__trigger'
                aria-haspopup='listbox'
                aria-expanded={is_open}
                aria-label={`Display currency: ${currency}, ${DISPLAY_CURRENCY_NAMES[currency]}. ${rate_text}`}
                title={rate_text}
                onClick={() => setOpen(open => !open)}
                onKeyDown={event => {
                    if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        setOpen(true);
                    }
                }}
            >
                <span className='dcs__flag' aria-hidden='true'>
                    <CurrencyFlag code={currency} className='dcs__flag-svg' />
                </span>
                <span className='dcs__code'>{currency}</span>
                <span className={`dcs__dot${loading ? ' is-loading' : rates ? ' is-ready' : ' is-waiting'}`} aria-hidden='true' />
                <svg className='dcs__chevron' viewBox='0 0 12 8' width='10' height='7' aria-hidden='true'>
                    <path d='M1 1.5 6 6.5l5-5' fill='none' stroke='currentColor' strokeWidth='1.8' strokeLinecap='round' strokeLinejoin='round' />
                </svg>
            </button>

            {is_open && (
                <ul className='dcs__menu' role='listbox' aria-label='Display currency'>
                    {DISPLAY_CURRENCIES.map(code => {
                        const selected = code === currency;
                        return (
                            <li key={code} role='none'>
                                <button
                                    type='button'
                                    role='option'
                                    aria-selected={selected}
                                    className={`dcs__option${selected ? ' is-selected' : ''}`}
                                    onClick={() => select_currency(code)}
                                >
                                    <span className='dcs__flag dcs__flag--option' aria-hidden='true'>
                                        <CurrencyFlag code={code} className='dcs__flag-svg' />
                                    </span>
                                    <span className='dcs__option-text'>
                                        <strong>
                                            {DISPLAY_CURRENCY_SYMBOLS[code]} {code}
                                        </strong>
                                        <small>{DISPLAY_CURRENCY_NAMES[code]}</small>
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
                        Display only. Your Deriv balance, currency and trade stakes do not change.
                    </li>
                </ul>
            )}
        </div>
    );
};

export default DisplayCurrencySwitcher;
