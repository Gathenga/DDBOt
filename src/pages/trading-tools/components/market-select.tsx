import React from 'react';
import { filterMarkets, TChartMarket } from '@/pages/chart/chart-centre/chart-utils';
import { localize } from '@deriv-com/translations';
import './market-select.scss';

type TMarketSelect = {
    id: string;
    markets: TChartMarket[];
    value: string;
    onChange: (symbol: string) => void;
    disabled?: boolean;
};

/**
 * Searchable market picker. It filters the real active-symbol list from Deriv.
 * It never adds a market that Deriv did not send.
 */
const MarketSelect = ({ id, markets, value, onChange, disabled }: TMarketSelect) => {
    const [is_open, setIsOpen] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const [active_index, setActiveIndex] = React.useState(0);
    const wrapper_ref = React.useRef<HTMLDivElement>(null);
    const selected = markets.find(item => item.symbol === value);
    const visible = filterMarkets(markets, { query }).slice(0, 60);

    React.useEffect(() => {
        if (!is_open) return;
        const on_pointer = (event: MouseEvent) => {
            if (wrapper_ref.current && !wrapper_ref.current.contains(event.target as Node)) setIsOpen(false);
        };
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setIsOpen(false);
        };
        document.addEventListener('mousedown', on_pointer);
        document.addEventListener('keydown', on_key);
        return () => {
            document.removeEventListener('mousedown', on_pointer);
            document.removeEventListener('keydown', on_key);
        };
    }, [is_open]);

    React.useEffect(() => {
        setActiveIndex(0);
    }, [query, is_open]);

    const choose = (symbol: string) => {
        onChange(symbol);
        setIsOpen(false);
        setQuery('');
    };

    const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'ArrowDown') {
            event.preventDefault();
            setActiveIndex(index => Math.min(Math.max(visible.length - 1, 0), index + 1));
            return;
        }
        if (event.key === 'ArrowUp') {
            event.preventDefault();
            setActiveIndex(index => Math.max(0, index - 1));
            return;
        }
        if (event.key === 'Enter') {
            const option = visible[active_index];
            if (option) {
                event.preventDefault();
                choose(option.symbol);
            }
        }
    };

    return (
        <div className='tt-market' ref={wrapper_ref}>
            <button
                type='button'
                id={id}
                className='tt-market__trigger'
                aria-haspopup='listbox'
                aria-expanded={is_open}
                disabled={disabled}
                onClick={() => setIsOpen(open => !open)}
            >
                <span>
                    {selected
                        ? selected.name
                        : markets.length
                          ? localize('Select a market')
                          : localize('No markets available')}
                </span>
                <small>{selected ? `· ${selected.symbol}` : '—'}</small>
            </button>

            {is_open && (
                <div className='tt-market__panel'>
                    <input
                        autoFocus
                        type='search'
                        className='tt-market__search'
                        value={query}
                        placeholder={localize('Search markets')}
                        aria-label={localize('Search markets')}
                        aria-activedescendant={visible[active_index] ? `${id}-option-${visible[active_index].symbol}` : undefined}
                        onChange={event => setQuery(event.target.value)}
                        onKeyDown={onSearchKeyDown}
                    />
                    <div className='tt-market__list' role='listbox' aria-label={localize('Markets')}>
                        {!markets.length && (
                            <p className='tt-market__empty'>
                                {localize('Deriv did not send the market list. Check the connection.')}
                            </p>
                        )}
                        {markets.length > 0 && visible.length === 0 && (
                            <p className='tt-market__empty'>{localize('No market matches the search.')}</p>
                        )}
                        {visible.map((item, index) => (
                            <button
                                type='button'
                                key={item.symbol}
                                id={`${id}-option-${item.symbol}`}
                                role='option'
                                aria-selected={item.symbol === value}
                                className={`tt-market__option ${item.symbol === value ? 'is-selected' : ''} ${index === active_index ? 'is-active' : ''}`}
                                onMouseEnter={() => setActiveIndex(index)}
                                onClick={() => choose(item.symbol)}
                            >
                                <span>{item.name}</span>
                                <small>
                                    {item.symbol} · {item.market_label}
                                </small>
                                <i className={`tt-market__dot ${item.is_open ? 'is-open' : ''}`} aria-hidden='true' />
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
};

export default MarketSelect;
