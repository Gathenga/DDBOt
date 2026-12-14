import { localize } from '@deriv-com/translations';
import { filterMarkets, getMarketGroups, TChartMarket } from './chart-utils';

type TChartMarketsPanel = {
    markets: TChartMarket[];
    favourites: string[];
    selected_symbol?: string;
    query: string;
    onQueryChange: (value: string) => void;
    market: string;
    onMarketChange: (value: string) => void;
    only_favourites: boolean;
    onOnlyFavouritesChange: (value: boolean) => void;
    onSelect: (symbol: string) => void;
    onToggleFavourite: (symbol: string) => void;
    connected: boolean;
    loading: boolean;
};

const ChartMarketsPanel = ({
    markets,
    favourites,
    selected_symbol,
    query,
    onQueryChange,
    market,
    onMarketChange,
    only_favourites,
    onOnlyFavouritesChange,
    onSelect,
    onToggleFavourite,
    connected,
    loading,
}: TChartMarketsPanel) => {
    const groups = getMarketGroups(markets);
    const visible = filterMarkets(markets, {
        query,
        market,
        favourites,
        only_favourites,
    });

    return (
        <aside className='chart-markets' aria-label={localize('Market list')}>
            <div className='chart-markets__head'>
                <h3>{localize('Markets')}</h3>
                <span>{visible.length}</span>
            </div>

            <input
                type='search'
                className='chart-markets__search'
                placeholder={localize('Search markets')}
                value={query}
                onChange={event => onQueryChange(event.target.value)}
                aria-label={localize('Search markets')}
            />

            <div className='chart-markets__filters'>
                <button
                    type='button'
                    className={`chart-markets__filter ${only_favourites ? 'is-active' : ''}`}
                    aria-pressed={only_favourites}
                    onClick={() => onOnlyFavouritesChange(!only_favourites)}
                >
                    ★ {localize('Favourites')} ({favourites.length})
                </button>
                <select
                    className='chart-markets__select'
                    value={market}
                    onChange={event => onMarketChange(event.target.value)}
                    aria-label={localize('Market category')}
                >
                    <option value='all'>{localize('All markets')} ({markets.length})</option>
                    {groups.map(group => (
                        <option key={group.value} value={group.value}>
                            {group.label} ({group.count})
                        </option>
                    ))}
                </select>
            </div>

            <div className='chart-markets__list'>
                {loading && (
                    <div className='chart-markets__empty'>
                        <span className='chart-markets__spinner' aria-hidden='true' />
                        {localize('Loading markets...')}
                    </div>
                )}
                {!loading && !connected && markets.length === 0 && (
                    <div className='chart-markets__empty'>
                        <strong>{localize('Markets are unavailable')}</strong>
                        <span>{localize('The Deriv connection is not open. No market list can be loaded.')}</span>
                    </div>
                )}
                {!loading && markets.length > 0 && visible.length === 0 && (
                    <div className='chart-markets__empty'>
                        <strong>{localize('No market matches')}</strong>
                        <span>{localize('Change the search or the filters.')}</span>
                    </div>
                )}
                {visible.map(item => {
                    const is_favourite = favourites.includes(item.symbol);
                    const is_selected = selected_symbol === item.symbol;
                    return (
                        <div
                            className={`chart-markets__row ${is_selected ? 'is-selected' : ''}`}
                            key={item.symbol}
                        >
                            <button
                                type='button'
                                className={`chart-markets__star ${is_favourite ? 'is-active' : ''}`}
                                aria-label={
                                    is_favourite
                                        ? localize('Remove from favourites')
                                        : localize('Add to favourites')
                                }
                                aria-pressed={is_favourite}
                                onClick={() => onToggleFavourite(item.symbol)}
                            >
                                {is_favourite ? '★' : '☆'}
                            </button>
                            <button
                                type='button'
                                className='chart-markets__name'
                                onClick={() => onSelect(item.symbol)}
                                aria-current={is_selected ? 'true' : undefined}
                            >
                                <span>{item.name}</span>
                                <small>{item.symbol}</small>
                            </button>
                            <span
                                className={`chart-markets__dot ${item.is_open ? 'is-open' : ''}`}
                                title={item.is_open ? localize('Market open') : localize('Market closed')}
                            />
                        </div>
                    );
                })}
            </div>
        </aside>
    );
};

export default ChartMarketsPanel;
