import { useEffect, useMemo, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import { useApiBase } from '@/hooks/useApiBase';
import { useStore } from '@/hooks/useStore';
import { useDevice } from '@deriv-com/ui';
import {
    DASHBOARD_WIDGET_IDS,
    WIDGET_LABELS,
    loadLayout,
    moveWidget,
    normalizeLayout,
    resetLayout,
    saveLayout,
    toggleWidget,
    type TDashboardLayout,
    type TDashboardWidgetId,
} from './command-centre-layout';
import {
    AccountOverview,
    BotActivity,
    ChartsWidget,
    MarketCentre,
    MarketIntelligence,
    PerformanceWidget,
    QuickAccess,
    RecentActivity,
    SystemActivity,
} from './command-centre-widgets';
import { calculateSessionStats } from './command-centre-utils';
import {
    useBalanceHistory,
    useFxRates,
    useMarketCatalogue,
    useMarketFavourites,
    useMarketTicks,
    useSessionEvents,
    useTrades,
} from './use-command-centre-data';
import './command-centre.scss';

type TCommandCentreProps = {
    handleTabChange: (index: number) => void;
};

const CommandCentre = observer(({ handleTabChange }: TCommandCentreProps) => {
    const { client, run_panel, journal, load_modal, dashboard, chart_store } = useStore();
    const { connectionStatus } = useApiBase();
    const { isDesktop } = useDevice();

    const trades = useTrades();
    const stats = useMemo(() => calculateSessionStats(trades), [trades]);
    const rates = useFxRates();
    const markets = useMarketCatalogue(connectionStatus);
    const { favourites, toggleFavourite } = useMarketFavourites();
    const [layout, setLayout] = useState<TDashboardLayout>(() => loadLayout());
    const [is_customising, setIsCustomising] = useState(false);

    const watched_symbols = useMemo(() => {
        const all_symbols = markets.map(market => market.symbol);
        const valid = new Set(all_symbols);
        const valid_favourites = favourites.filter(symbol => valid.has(symbol));
        // Deriv limits live subscriptions for one socket. Keep room for the
        // Analysis tool, the chart and bot ticks.
        const MAX_DASHBOARD_TICKS = 16;
        const selected = Array.from(new Set([...valid_favourites, ...all_symbols]));
        return selected.slice(0, MAX_DASHBOARD_TICKS);
    }, [favourites, markets]);

    const { ticks, unavailable } = useMarketTicks(
        watched_symbols,
        connectionStatus === CONNECTION_STATUS.OPENED
    );
    const balance_history = useBalanceHistory(client.loginid, Number(client.balance), client.is_logged_in);
    const session_events = useSessionEvents(connectionStatus, run_panel.is_running);

    useEffect(() => {
        saveLayout(layout);
    }, [layout]);

    const updateLayout = (next: TDashboardLayout) => setLayout(normalizeLayout(next));

    const openTab = (index: number, hash: string) => {
        // Main keeps the URL hash in sync when the active tab changes.
        void hash;
        handleTabChange(index);
    };

    const openAppearance = () => {
        window.dispatchEvent(new CustomEvent('davies:open-appearance'));
    };

    const openImport = () => {
        handleTabChange(1);
        load_modal.toggleLoadModal();
    };

    const openTradingView = () => {
        dashboard.setTradingViewModalVisibility();
    };

    const chooseMarket = (symbol: string) => {
        dashboard.setBotBuilderSymbol(symbol);
        handleTabChange(1);
    };

    const openChart = (symbol: string) => {
        chart_store?.onSymbolChange(symbol);
        handleTabChange(2);
    };

    const openStrategy = (id: string) => {
        const strategy = (load_modal.dashboard_strategies ?? []).find(item => item.id === id);
        if (strategy) {
            load_modal.loadStrategyToBuilder(strategy, false);
            handleTabChange(1);
        }
    };

    const renderWidget = (id: TDashboardWidgetId) => {
        switch (id) {
            case 'account':
                return (
                    <AccountOverview
                        client={client}
                        stats={stats}
                        trades={trades}
                        status={connectionStatus}
                        rates={rates}
                    />
                );
            case 'performance':
                return <PerformanceWidget stats={stats} currency={client.currency || 'USD'} />;
            case 'markets':
                return (
                    <MarketCentre
                        markets={markets}
                        ticks={ticks}
                        unavailable={unavailable}
                        favourites={favourites}
                        toggle_favourite={toggleFavourite}
                        status={connectionStatus}
                        on_choose_market={chooseMarket}
                        on_open_chart={openChart}
                    />
                );
            case 'charts':
                return (
                    <ChartsWidget
                        trades={trades}
                        balance_history={balance_history}
                        status={connectionStatus}
                        currency={client.currency || 'USD'}
                    />
                );
            case 'bots':
                return (
                    <BotActivity
                        run_panel={run_panel}
                        strategies={load_modal.dashboard_strategies ?? []}
                        on_open_bot={() => handleTabChange(1)}
                        on_open_strategy={openStrategy}
                    />
                );
            case 'activity':
                return <RecentActivity trades={trades} currency={client.currency || 'USD'} />;
            case 'quick':
                return (
                    <QuickAccess
                        on_open_tab={openTab}
                        on_import={openImport}
                        on_trading_view={openTradingView}
                        on_appearance={openAppearance}
                        can_open_trading_view={isDesktop}
                    />
                );
            case 'intelligence':
                return <MarketIntelligence markets={markets} ticks={ticks} status={connectionStatus} />;
            case 'system':
                return <SystemActivity events={session_events} journal={journal} />;
            default:
                return null;
        }
    };

    const visible_widgets = layout.order.filter(id => !layout.hidden.includes(id));

    return (
        <section
            className={`command-centre command-centre--${layout.density}`}
            aria-label='Trading command centre'
        >
            <header className='command-centre__header'>
                <div>
                    <h2 className='command-centre__title'>Command centre</h2>
                    <p className='command-centre__subtitle'>
                        Account, markets and bot activity in one view. Values come from the live Deriv connection and
                        from data saved on this device.
                    </p>
                </div>
                <div className='command-centre__actions'>
                    <button
                        type='button'
                        className='cc-button'
                        aria-expanded={is_customising}
                        aria-controls='cc-layout-panel'
                        onClick={() => setIsCustomising(open => !open)}
                    >
                        {is_customising ? 'Close layout' : 'Customise'}
                    </button>
                </div>
            </header>

            {is_customising && (
                <div className='cc-layout-panel' id='cc-layout-panel'>
                    <div className='cc-layout-panel__top'>
                        <div>
                            <span className='cc-label'>Spacing</span>
                            <div className='cc-segmented' role='group' aria-label='Dashboard spacing'>
                                {(['comfortable', 'compact'] as const).map(density => (
                                    <button
                                        key={density}
                                        type='button'
                                        className='cc-segmented__button'
                                        aria-pressed={layout.density === density}
                                        data-selected={layout.density === density}
                                        onClick={() => updateLayout({ ...layout, density })}
                                    >
                                        {density === 'comfortable' ? 'Comfortable' : 'Compact'}
                                    </button>
                                ))}
                            </div>
                        </div>
                        <button type='button' className='cc-button' onClick={() => setLayout(resetLayout())}>
                            Restore default layout
                        </button>
                    </div>

                    <ul className='cc-layout-list'>
                        {layout.order.map((id, index) => {
                            const is_hidden = layout.hidden.includes(id);
                            return (
                                <li key={id} className={is_hidden ? 'is-hidden' : ''}>
                                    <span className='cc-layout-list__name'>{WIDGET_LABELS[id]}</span>
                                    <div className='cc-layout-list__actions'>
                                        <button
                                            type='button'
                                            className='cc-icon-button'
                                            aria-label={`Move ${WIDGET_LABELS[id]} up`}
                                            disabled={index === 0}
                                            onClick={() => updateLayout(moveWidget(layout, id, -1))}
                                        >
                                            ↑
                                        </button>
                                        <button
                                            type='button'
                                            className='cc-icon-button'
                                            aria-label={`Move ${WIDGET_LABELS[id]} down`}
                                            disabled={index === layout.order.length - 1}
                                            onClick={() => updateLayout(moveWidget(layout, id, 1))}
                                        >
                                            ↓
                                        </button>
                                        <button
                                            type='button'
                                            className='cc-link-button'
                                            aria-pressed={!is_hidden}
                                            onClick={() => updateLayout(toggleWidget(layout, id))}
                                        >
                                            {is_hidden ? 'Show' : 'Hide'}
                                        </button>
                                    </div>
                                </li>
                            );
                        })}
                    </ul>
                    <p className='cc-note'>
                        The layout is saved in this browser. It does not change trading settings or account data.
                    </p>
                </div>
            )}

            {visible_widgets.length ? (
                <div className='command-centre__grid'>
                    {visible_widgets.map(id => (
                        <div key={id} className={`cc-widget cc-widget--${id}`}>
                            {renderWidget(id)}
                        </div>
                    ))}
                </div>
            ) : (
                <div className='cc-card cc-empty-state'>
                    <p>All widgets are hidden.</p>
                    <button type='button' className='cc-button' onClick={() => setLayout(resetLayout())}>
                        Restore default layout
                    </button>
                </div>
            )}

            <p className='command-centre__footnote'>
                DAVIES TRADING HUB shows only data it receives. Missing values stay empty. Estimated currency values are
                never used for trades. All {DASHBOARD_WIDGET_IDS.length} widgets can be rearranged above.
            </p>
        </section>
    );
});

export default CommandCentre;
