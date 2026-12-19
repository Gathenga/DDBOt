import { useEffect, useMemo, useState } from 'react';
import CurrencyFlag from '@/components/display-currency/currency-flag';
import DisplayCurrencySwitcher from '@/components/display-currency/display-currency-switcher';
import { CONNECTION_STATUS } from '@/external/bot-skeleton/services/api/observables/connection-status-stream';
import type ClientStore from '@/stores/client-store';
import type JournalStore from '@/stores/journal-store';
import type LoadModalStore from '@/stores/load-modal-store';
import type RunPanelStore from '@/stores/run-panel-store';
import {
    DISPLAY_CURRENCY_EVENT,
    DISPLAY_CURRENCY_NAMES,
    formatDisplayAmount,
    formatDisplaySignedAmount,
    formatNativeAmount,
    isDisplayCurrency,
    useDisplayMoney,
} from '@/utils/display-currency';
import {
    buildCumulativeProfit,
    buildDailyPerformance,
    calculateSessionStats,
    convertAmount,
    describeFreshness,
    describeTickAge,
    filterBalanceSamples,
    filterTradesByRange,
    formatAmount,
    formatSignedAmount,
    type TBalanceSample,
    type TRange,
    type TRates,
    type TSessionStats,
} from './command-centre-utils';
import type { TDashboardTrade, TMarket, TSessionEvent, TTick } from './use-command-centre-data';
import { DISPLAY_CURRENCY_KEY } from './use-command-centre-data';

const readDisplayCurrency = (fallback: string) => {
    try {
        const stored = window.localStorage.getItem(DISPLAY_CURRENCY_KEY);
        if (isDisplayCurrency(stored)) return stored;
    } catch {
        // Storage can be blocked.
    }
    return isDisplayCurrency(fallback) ? fallback : 'USD';
};

const connectionLabel = (status: CONNECTION_STATUS) => {
    if (status === CONNECTION_STATUS.OPENED) return 'Connected';
    if (status === CONNECTION_STATUS.CLOSED) return 'Disconnected';
    return 'Connecting';
};

const connectionTone = (status: CONNECTION_STATUS) =>
    status === CONNECTION_STATUS.OPENED ? 'ok' : status === CONNECTION_STATUS.CLOSED ? 'bad' : 'wait';

type TAccountOverviewProps = {
    client: ClientStore;
    stats: TSessionStats;
    trades: TDashboardTrade[];
    status: CONNECTION_STATUS;
    rates: TRates;
};

export const AccountOverview = ({ client, stats, trades, status, rates }: TAccountOverviewProps) => {
    const [display_currency, setDisplayCurrency] = useState(() => readDisplayCurrency(client.currency || 'USD'));

    useEffect(() => {
        const on_currency = (event: Event) => {
            const detail = (event as CustomEvent<string>).detail;
            setDisplayCurrency(isDisplayCurrency(detail) ? detail : readDisplayCurrency(client.currency || 'USD'));
        };
        window.addEventListener(DISPLAY_CURRENCY_EVENT, on_currency);
        return () => window.removeEventListener(DISPLAY_CURRENCY_EVENT, on_currency);
    }, [client.currency]);

    const account_currency = client.currency || 'USD';
    const balance_number = Number(client.balance);
    const has_balance = client.is_logged_in && Number.isFinite(balance_number);
    const estimate = has_balance ? convertAmount(balance_number, account_currency, display_currency, rates) : null;
    const rate_is_loading = rates.status === 'loading' || rates.status === 'idle';
    const display_name = DISPLAY_CURRENCY_NAMES[display_currency];
    const converted_view = display_currency !== account_currency && estimate !== null;
    const native_balance_text = formatNativeAmount(balance_number, account_currency);
    const convert_pl = (value: number) => convertAmount(value, account_currency, display_currency, rates);
    const pl_text = (value: number) => {
        const converted = display_currency !== account_currency ? convert_pl(value) : null;
        if (converted !== null) return formatDisplaySignedAmount(converted, display_currency);
        return formatSignedAmount(value, account_currency);
    };
    const today = filterTradesByRange(trades, 'today');
    const today_profit = today.length
        ? today.filter(trade => !trade.is_open).reduce((total, trade) => total + trade.profit, 0)
        : null;

    return (
        <div className='cc-card cc-account'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Account overview</h3>
                    <p className='cc-card__subtitle'>Your Deriv account, as reported by the platform.</p>
                </div>
                <span className={`cc-badge cc-badge--${connectionTone(status)}`} role='status'>
                    <span className='cc-badge__dot' />
                    {connectionLabel(status)}
                </span>
            </div>

            <div className='cc-account__main'>
                <div className='cc-account__balance-block'>
                    <span className='cc-label'>
                        Account balance
                        {has_balance
                            ? display_currency !== account_currency
                                ? ` (shown in ${display_currency})`
                                : ` (${account_currency})`
                            : ''}
                    </span>
                    <div className='cc-account__balance-row'>
                        <strong className='cc-account__balance'>
                            {has_balance
                                ? converted_view && estimate !== null
                                    ? formatDisplayAmount(estimate, display_currency)
                                    : formatAmount(balance_number, account_currency, 2)
                                : '—'}
                        </strong>
                        <DisplayCurrencySwitcher variant='inline' />
                    </div>
                    <span className='cc-account__balance-note'>
                        {client.is_logged_in
                            ? converted_view
                                ? `Native Deriv balance: ${native_balance_text}. The ${display_name} amount is a display conversion only. Your account, stakes and trades stay in ${account_currency}.`
                                : `Actual Deriv account balance in ${account_currency}. Use the currency menu to show it in Cash (KES), USD, GBP or EUR. This is a display conversion only.`
                            : 'Sign in to load your account balance.'}
                    </span>

                    {has_balance && display_currency !== account_currency && (
                        <div className='cc-account__converted' aria-live='polite'>
                            <span className='cc-account__converted-flag' aria-hidden='true'>
                                <CurrencyFlag code={display_currency} />
                            </span>
                            {estimate !== null ? (
                                <>
                                    <strong>{native_balance_text} native</strong>
                                    <span>
                                        Converted to {display_name} ({display_currency}) for display.
                                    </span>
                                </>
                            ) : rate_is_loading ? (
                                <span>Loading the {display_currency} display rate… The native balance stays visible.</span>
                            ) : (
                                <span>
                                    {display_currency} display rate is temporarily unavailable. The native balance stays
                                    visible and the rate retries automatically.
                                </span>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {has_balance && display_currency !== account_currency && (
                <p className='cc-callout'>
                    <strong>Display conversion only:</strong> the {display_name} amount is a converted view. Your real
                    balance, payouts and trade stakes stay in {account_currency}.
                    {rates.source && (
                        <span className='cc-callout__meta'>
                            {' '}
                            Rates: {rates.source}
                            {rates.cached ? ' (cached)' : ''}
                            {rates.updated_at ? ` · updated ${new Date(rates.updated_at).toLocaleString()}` : ''}.
                        </span>
                    )}
                </p>
            )}
            {display_currency === account_currency && (
                <p className='cc-callout cc-callout--quiet'>
                    The display currency matches the account currency, so no conversion is needed.
                </p>
            )}

            <dl className='cc-kv'>
                <div>
                    <dt>Account type</dt>
                    <dd>{client.is_logged_in ? (client.is_virtual ? 'Demo' : 'Real') : '—'}</dd>
                </div>
                <div>
                    <dt>Connected account</dt>
                    <dd>{client.loginid || 'Not signed in'}</dd>
                </div>
                <div>
                    <dt>Session profit/loss</dt>
                    <dd className={stats.total ? (stats.net >= 0 ? 'cc-up' : 'cc-down') : ''}>
                        {stats.total ? `${pl_text(stats.net)} (${stats.total} trades)` : 'No completed trades'}
                    </dd>
                </div>
                <div>
                    <dt>Today&apos;s profit/loss</dt>
                    <dd className={today_profit !== null ? (today_profit >= 0 ? 'cc-up' : 'cc-down') : ''}>
                        {today_profit === null ? 'No trades today' : pl_text(today_profit)}
                    </dd>
                </div>
                <div>
                    <dt>Account status</dt>
                    <dd>{client.is_logged_in ? (client.account_status?.status?.[0] ?? 'Active') : 'Not signed in'}</dd>
                </div>
                <div>
                    <dt>Residence</dt>
                    <dd>{client.account_settings?.country_code || '—'}</dd>
                </div>
            </dl>
            <p className='cc-note'>
                Session figures come from bot trades kept on this device. They are separate from your full Deriv account
                history.
            </p>
        </div>
    );
};

export const PerformanceWidget = ({ stats, currency }: { stats: TSessionStats; currency: string }) => {
    const { display_currency, convert } = useDisplayMoney();
    const currency_value = (value: number) => {
        if (!stats.total) return '—';
        const converted = convert(value, currency);
        if (converted === null) return formatNativeAmount(value, currency);
        return display_currency === currency
            ? formatAmount(converted, currency, 2)
            : formatDisplayAmount(converted, display_currency);
    };
    const native_note =
        stats.total && display_currency !== currency
            ? `Converted from ${currency} for display only. Stakes and trades stay in ${currency}.`
            : null;

    const metrics = [
        { label: 'Total trades', value: stats.total ? String(stats.total) : '—' },
        { label: 'Winning trades', value: stats.total ? String(stats.wins) : '—' },
        { label: 'Losing trades', value: stats.total ? String(stats.losses) : '—' },
        { label: 'Win rate', value: stats.win_rate === null ? '—' : `${stats.win_rate.toFixed(1)}%` },
        {
            label: 'Net profit/loss',
            value: currency_value(stats.net),
            tone: stats.total ? (stats.net > 0 ? 'up' : stats.net < 0 ? 'down' : '') : '',
        },
        { label: 'Gross profit', value: currency_value(stats.gross_profit), tone: stats.total ? 'up' : '' },
        { label: 'Gross loss', value: currency_value(stats.gross_loss), tone: stats.total ? 'down' : '' },
        { label: 'Largest win', value: currency_value(stats.largest_win) },
        { label: 'Largest loss', value: currency_value(stats.largest_loss) },
        { label: 'Max drawdown (session)', value: currency_value(stats.max_drawdown) },
    ];

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Trading performance</h3>
                    <p className='cc-card__subtitle'>Session statistics from completed bot trades.</p>
                </div>
            </div>
            <div className='cc-metrics'>
                {metrics.map(metric => (
                    <div key={metric.label} className='cc-metric'>
                        <span className='cc-metric__label'>{metric.label}</span>
                        <span className={`cc-metric__value ${metric.tone ? `cc-${metric.tone}` : ''}`}>
                            {metric.value}
                        </span>
                    </div>
                ))}
            </div>
            {native_note && <p className='cc-note'>{native_note}</p>}
            {!stats.total && (
                <p className='cc-empty'>
                    No completed bot trades in this session. Run a bot to fill these values. Full account history is not
                    loaded on this page.
                </p>
            )}
        </div>
    );
};

type TMarketCentreProps = {
    markets: TMarket[];
    ticks: Record<string, TTick>;
    unavailable: Record<string, string>;
    favourites: string[];
    toggle_favourite: (symbol: string) => void;
    status: CONNECTION_STATUS;
    on_choose_market: (symbol: string) => void;
    on_open_chart: (symbol: string) => void;
};

export const MarketCentre = ({
    markets,
    ticks,
    unavailable,
    favourites,
    toggle_favourite,
    status,
    on_choose_market,
    on_open_chart,
}: TMarketCentreProps) => {
    const [search, setSearch] = useState('');

    const visible_markets = useMemo(() => {
        const query = search.trim().toLowerCase();
        return markets
            .filter(
                market =>
                    !query || market.name.toLowerCase().includes(query) || market.symbol.toLowerCase().includes(query)
            )
            .sort((a, b) => {
                const a_favourite = favourites.includes(a.symbol) ? 0 : 1;
                const b_favourite = favourites.includes(b.symbol) ? 0 : 1;
                if (a_favourite !== b_favourite) return a_favourite - b_favourite;
                return a.name.localeCompare(b.name);
            });
    }, [markets, search, favourites]);

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Live market centre</h3>
                    <p className='cc-card__subtitle'>
                        Synthetic and derived markets. Prices come from real Deriv tick subscriptions.
                    </p>
                </div>
                <span className={`cc-badge cc-badge--${connectionTone(status)}`}>
                    <span className='cc-badge__dot' />
                    {connectionLabel(status)}
                </span>
            </div>

            <div className='cc-toolbar'>
                <input
                    className='cc-search'
                    type='search'
                    placeholder='Search markets'
                    value={search}
                    onChange={event => setSearch(event.target.value)}
                    aria-label='Search markets'
                />
                <span className='cc-toolbar__meta'>
                    {markets.length} markets · {favourites.length} favourite{favourites.length === 1 ? '' : 's'}
                </span>
            </div>

            <div className='cc-table-wrap'>
                <table className='cc-table cc-table--markets'>
                    <thead>
                        <tr>
                            <th scope='col'>Favourite</th>
                            <th scope='col'>Market</th>
                            <th scope='col'>Price</th>
                            <th scope='col'>Move</th>
                            <th scope='col'>Status</th>
                            <th scope='col'>Action</th>
                        </tr>
                    </thead>
                    <tbody>
                        {visible_markets.map(market => {
                            const tick = ticks[market.symbol];
                            const is_favourite = favourites.includes(market.symbol);
                            return (
                                <tr key={market.symbol}>
                                    <td>
                                        <button
                                            type='button'
                                            className={`cc-star ${is_favourite ? 'is-active' : ''}`}
                                            aria-label={
                                                is_favourite
                                                    ? `Remove ${market.name} from favourites`
                                                    : `Add ${market.name} to favourites`
                                            }
                                            aria-pressed={is_favourite}
                                            onClick={() => toggle_favourite(market.symbol)}
                                        >
                                            {is_favourite ? '★' : '☆'}
                                        </button>
                                    </td>
                                    <td>
                                        <span className='cc-market-name'>{market.name}</span>
                                        <span className='cc-market-symbol'>{market.symbol}</span>
                                    </td>
                                    <td className='cc-mono'>{tick ? tick.quote.toFixed(3) : '—'}</td>
                                    <td
                                        className={
                                            tick?.direction === 'up'
                                                ? 'cc-up'
                                                : tick?.direction === 'down'
                                                  ? 'cc-down'
                                                  : ''
                                        }
                                    >
                                        {tick
                                            ? tick.direction === 'up'
                                                ? '▲'
                                                : tick.direction === 'down'
                                                  ? '▼'
                                                  : '•'
                                            : '—'}
                                    </td>
                                    <td>
                                        <span
                                            className={`cc-pill ${
                                                tick
                                                    ? 'cc-pill--live'
                                                    : unavailable[market.symbol]
                                                      ? 'cc-pill--bad'
                                                      : 'cc-pill--idle'
                                            }`}
                                            title={unavailable[market.symbol] || undefined}
                                        >
                                            {tick
                                                ? describeTickAge(tick.epoch)
                                                : unavailable[market.symbol]
                                                  ? 'Unavailable'
                                                  : 'Waiting'}
                                        </span>
                                    </td>
                                    <td className='cc-market-actions'>
                                        <button
                                            type='button'
                                            className='cc-link-button'
                                            onClick={() => on_choose_market(market.symbol)}
                                        >
                                            Use
                                        </button>
                                        <button
                                            type='button'
                                            className='cc-link-button'
                                            onClick={() => on_open_chart(market.symbol)}
                                        >
                                            Chart
                                        </button>
                                    </td>
                                </tr>
                            );
                        })}
                    </tbody>
                </table>
            </div>
            {!visible_markets.length && <p className='cc-empty'>No market matches “{search}”.</p>}
            {status !== CONNECTION_STATUS.OPENED && (
                <p className='cc-note'>
                    No live connection. Market names are available, but prices stay empty until Deriv connects.
                </p>
            )}
        </div>
    );
};

const LineChart = ({
    values,
    label,
    tone = 'accent',
}: {
    values: number[];
    label: string;
    tone?: 'accent' | 'profit';
}) => {
    if (values.length < 2) {
        return <p className='cc-chart-empty'>Not enough data yet.</p>;
    }

    const width = 240;
    const height = 76;
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const points = values
        .map((value, index) => {
            const x = (index / (values.length - 1)) * width;
            const y = height - ((value - min) / span) * (height - 6) - 3;
            return `${x.toFixed(1)},${y.toFixed(1)}`;
        })
        .join(' ');

    return (
        <svg className={`cc-spark cc-spark--${tone}`} viewBox={`0 0 ${width} ${height}`} role='img' aria-label={label}>
            <polyline points={points} fill='none' strokeWidth='2' vectorEffect='non-scaling-stroke' />
        </svg>
    );
};

const BarChart = ({ values, label }: { values: number[]; label: string }) => {
    if (!values.length) return <p className='cc-chart-empty'>No data in this range.</p>;

    const max = Math.max(...values.map(value => Math.abs(value)), 1);
    return (
        <div className='cc-bars' role='img' aria-label={label}>
            {values.map((value, index) => (
                <span
                    key={index}
                    className={`cc-bars__bar ${value < 0 ? 'is-negative' : 'is-positive'}`}
                    style={{ height: `${Math.max(4, (Math.abs(value) / max) * 100)}%` }}
                />
            ))}
        </div>
    );
};

export const ChartsWidget = ({
    trades,
    balance_history,
    status,
    currency,
}: {
    trades: TDashboardTrade[];
    balance_history: TBalanceSample[];
    status: CONNECTION_STATUS;
    currency: string;
}) => {
    const [range, setRange] = useState<TRange>('7d');
    const { display_currency, convert } = useDisplayMoney();
    const ranges: { id: TRange; label: string }[] = [
        { id: 'today', label: 'Today' },
        { id: '7d', label: '7 days' },
        { id: '30d', label: '30 days' },
        { id: 'all', label: 'All history' },
    ];

    const range_trades = filterTradesByRange(trades, range);
    const closed = range_trades.filter(trade => !trade.is_open);
    const cumulative = buildCumulativeProfit([...closed].reverse());
    const daily = buildDailyPerformance(trades, range);
    const balance_points = filterBalanceSamples(balance_history, range);
    const range_stats = calculateSessionStats(range_trades);

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Performance charts</h3>
                    <p className='cc-card__subtitle'>
                        Built from recorded balance samples and completed bot trades on this device.
                    </p>
                </div>
                <div className='cc-segmented' role='group' aria-label='Chart time range'>
                    {ranges.map(item => (
                        <button
                            key={item.id}
                            type='button'
                            className='cc-segmented__button'
                            aria-pressed={range === item.id}
                            data-selected={range === item.id}
                            onClick={() => setRange(item.id)}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
            </div>

            <div className='cc-charts'>
                <div className='cc-chart'>
                    <div className='cc-chart__head'>
                        <span>Account balance history</span>
                        <span className='cc-chart__meta'>{balance_points.length} samples</span>
                    </div>
                    <LineChart values={balance_points.map(sample => sample.value)} label='Balance history' />
                    {balance_points.length < 2 && (
                        <p className='cc-chart-note'>
                            Balance history is recorded on this device while the dashboard is open. It cannot be rebuilt
                            from past account data.
                        </p>
                    )}
                </div>

                <div className='cc-chart'>
                    <div className='cc-chart__head'>
                        <span>Profit/loss history</span>
                        <span className={`cc-chart__meta ${range_stats.net >= 0 ? 'cc-up' : 'cc-down'}`}>
                            {closed.length
                                ? (() => {
                                      const converted = convert(range_stats.net, currency);
                                      if (converted === null || display_currency === currency)
                                          return formatSignedAmount(range_stats.net, currency);
                                      return formatDisplaySignedAmount(converted, display_currency);
                                  })()
                                : 'No trades'}
                        </span>
                    </div>
                    <LineChart values={cumulative} label='Profit and loss history' tone='profit' />
                </div>

                <div className='cc-chart'>
                    <div className='cc-chart__head'>
                        <span>Daily performance</span>
                        <span className='cc-chart__meta'>{daily.length} days</span>
                    </div>
                    <BarChart values={daily.map(point => point.profit)} label='Daily profit and loss' />
                </div>

                <div className='cc-chart'>
                    <div className='cc-chart__head'>
                        <span>Win/loss distribution</span>
                        <span className='cc-chart__meta'>
                            {range_stats.total ? `${range_stats.wins}W / ${range_stats.losses}L` : 'No trades'}
                        </span>
                    </div>
                    {range_stats.total ? (
                        <div className='cc-split' role='img' aria-label='Win and loss distribution'>
                            <span
                                className='cc-split__win'
                                style={{ width: `${((range_stats.wins || 0) / range_stats.total) * 100}%` }}
                            />
                            <span
                                className='cc-split__loss'
                                style={{ width: `${((range_stats.losses || 0) / range_stats.total) * 100}%` }}
                            />
                        </div>
                    ) : (
                        <p className='cc-chart-empty'>No completed trades in this range.</p>
                    )}
                </div>

                <div className='cc-chart cc-chart--wide'>
                    <div className='cc-chart__head'>
                        <span>Trading activity</span>
                        <span className='cc-chart__meta'>{range_trades.length} trades</span>
                    </div>
                    <BarChart values={daily.map(point => point.count)} label='Trades per day' />
                </div>
            </div>

            {status !== CONNECTION_STATUS.OPENED && (
                <p className='cc-note'>The page is offline. Charts show only data saved on this device.</p>
            )}
        </div>
    );
};

type TBotActivityProps = {
    run_panel: RunPanelStore;
    strategies: LoadModalStore['dashboard_strategies'];
    on_open_bot: () => void;
    on_open_strategy: (id: string) => void;
};

export const BotActivity = ({ run_panel, strategies, on_open_bot, on_open_strategy }: TBotActivityProps) => {
    const saved = strategies.slice(0, 5);

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Bot activity centre</h3>
                    <p className='cc-card__subtitle'>The real state of the bot engine in this tab.</p>
                </div>
                <span className={`cc-badge ${run_panel.is_running ? 'cc-badge--ok' : 'cc-badge--idle'}`}>
                    <span className='cc-badge__dot' />
                    {run_panel.is_running ? 'Running' : 'Idle'}
                </span>
            </div>

            <div className='cc-bot'>
                <div>
                    <span className='cc-label'>Current bot</span>
                    <strong className='cc-bot__name'>
                        {run_panel.is_running ? 'Workspace bot' : 'No bot is running'}
                    </strong>
                    <span className='cc-note cc-note--inline'>
                        {run_panel.is_running
                            ? `Stage: ${run_panel.contract_stage}`
                            : 'Open the Bot Builder to load or build a strategy.'}
                    </span>
                </div>
                <div className='cc-bot__actions'>
                    <button type='button' className='cc-button' onClick={on_open_bot}>
                        Open bot
                    </button>
                    <button
                        type='button'
                        className='cc-button cc-button--danger'
                        onClick={() => run_panel.onStopBotClick()}
                        disabled={!run_panel.is_running}
                    >
                        Stop
                    </button>
                    <button
                        type='button'
                        className='cc-button'
                        disabled
                        title='The bot engine has no pause or resume. Use Stop, then run again.'
                    >
                        Pause
                    </button>
                </div>
            </div>
            <p className='cc-note'>
                Pause and resume are not part of the current bot engine, so they stay disabled. Stop works on the live
                bot.
            </p>

            <div className='cc-subhead'>Saved bots on this device</div>
            {saved.length ? (
                <ul className='cc-list'>
                    {saved.map(strategy => (
                        <li key={strategy.id} className='cc-list__item'>
                            <div>
                                <span className='cc-list__title'>{strategy.name || 'Untitled bot'}</span>
                                <span className='cc-list__meta'>
                                    {strategy.save_type || 'Local'}
                                    {strategy.timestamp
                                        ? ` · ${new Date(strategy.timestamp).toLocaleDateString()}`
                                        : ''}
                                </span>
                            </div>
                            <button
                                type='button'
                                className='cc-link-button'
                                onClick={() => on_open_strategy(strategy.id)}
                            >
                                Open
                            </button>
                        </li>
                    ))}
                </ul>
            ) : (
                <p className='cc-empty'>No saved bots found on this device.</p>
            )}
            <p className='cc-note'>
                Bot profit/loss is the session figure in Account overview. It is shown only when real bot trades exist.
            </p>
        </div>
    );
};

export const RecentActivity = ({ trades, currency }: { trades: TDashboardTrade[]; currency: string }) => {
    const recent = trades.slice(0, 8);
    const { display_currency, convert } = useDisplayMoney();
    const money = (value: number, signed = false) => {
        const converted = display_currency !== currency ? convert(value, currency) : null;
        if (converted === null) return signed ? formatSignedAmount(value, currency) : formatAmount(value, currency, 2);
        return signed
            ? formatDisplaySignedAmount(converted, display_currency)
            : formatDisplayAmount(converted, display_currency);
    };
    const native_title = (value: number) =>
        display_currency !== currency ? `Original Deriv amount: ${formatNativeAmount(value, currency)}` : undefined;

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Recent trading activity</h3>
                    <p className='cc-card__subtitle'>Bot contracts from this session.</p>
                </div>
                <a
                    className='cc-link'
                    href='https://app.deriv.com/reports/positions'
                    target='_blank'
                    rel='noopener noreferrer'
                >
                    Full history in Deriv
                </a>
            </div>

            {recent.length ? (
                <div className='cc-table-wrap'>
                    <table className='cc-table'>
                        <thead>
                            <tr>
                                <th scope='col'>Time</th>
                                <th scope='col'>Market</th>
                                <th scope='col'>Contract</th>
                                <th scope='col'>Stake</th>
                                <th scope='col'>Payout</th>
                                <th scope='col'>P/L</th>
                                <th scope='col'>Result</th>
                            </tr>
                        </thead>
                        <tbody>
                            {recent.map(trade => (
                                <tr key={trade.id}>
                                    <td>{trade.date_label}</td>
                                    <td>{trade.market}</td>
                                    <td>{trade.contract}</td>
                                    <td className='cc-mono' title={native_title(trade.stake)}>
                                        {money(trade.stake)}
                                        {display_currency !== currency && (
                                            <small className='cc-orig'>{formatNativeAmount(trade.stake, currency)}</small>
                                        )}
                                    </td>
                                    <td className='cc-mono' title={native_title(trade.payout)}>
                                        {money(trade.payout)}
                                        {display_currency !== currency && (
                                            <small className='cc-orig'>{formatNativeAmount(trade.payout, currency)}</small>
                                        )}
                                    </td>
                                    <td
                                        className={`cc-mono ${trade.profit >= 0 ? 'cc-up' : 'cc-down'}`}
                                        title={trade.is_open ? undefined : native_title(trade.profit)}
                                    >
                                        {trade.is_open ? 'Open' : money(trade.profit, true)}
                                        {!trade.is_open && display_currency !== currency && (
                                            <small className='cc-orig'>{formatNativeAmount(trade.profit, currency)}</small>
                                        )}
                                    </td>
                                    <td>
                                        <span
                                            className={`cc-pill ${
                                                trade.is_open
                                                    ? 'cc-pill--idle'
                                                    : trade.profit >= 0
                                                      ? 'cc-pill--live'
                                                      : 'cc-pill--loss'
                                            }`}
                                        >
                                            {trade.is_open ? 'Open' : trade.profit >= 0 ? 'Won' : 'Lost'}
                                        </span>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            ) : (
                <p className='cc-empty'>
                    No bot trades in this session. Your complete trading history is in your Deriv account reports.
                </p>
            )}
        </div>
    );
};

type TQuickAccessProps = {
    on_open_tab: (index: number, hash: string) => void;
    on_import: () => void;
    on_trading_view: () => void;
    on_appearance: () => void;
    can_open_trading_view: boolean;
};

export const QuickAccess = ({
    on_open_tab,
    on_import,
    on_trading_view,
    on_appearance,
    can_open_trading_view,
}: TQuickAccessProps) => {
    const items: { id: string; label: string; hint: string; action?: () => void }[] = [
        {
            id: 'builder',
            label: 'Bot Builder',
            hint: 'Build a strategy with blocks',
            action: () => on_open_tab(1, 'bot_builder'),
        },
        { id: 'import', label: 'Import XML Bot', hint: 'Load a saved bot file', action: on_import },
        { id: 'bots', label: 'Trading Bots', hint: 'Free bot templates', action: () => on_open_tab(4, 'free_bots') },
        { id: 'charts', label: 'Charts', hint: 'Market charts', action: () => on_open_tab(2, 'chart') },
        {
            id: 'tradingview',
            label: 'TradingView Charts',
            hint: can_open_trading_view ? 'Open the TradingView panel' : 'Available on desktop',
            action: can_open_trading_view ? on_trading_view : undefined,
        },
        { id: 'settings', label: 'Appearance', hint: 'Theme and navigation settings', action: on_appearance },
        { id: 'dcircles', label: 'D-Circles Analysis', hint: 'Planned feature' },
        { id: 'ai', label: 'AI Smart Scan', hint: 'Planned feature' },
        { id: 'signals', label: 'Signal Scanner', hint: 'Planned feature' },
        { id: 'bulk', label: 'Bulk Trader', hint: 'Planned feature' },
        { id: 'risk', label: 'Risk Calculator', hint: 'Planned feature' },
        { id: 'journal', label: 'My Trading Journal', hint: 'Planned feature' },
        { id: 'manual', label: 'Manual Trader', hint: 'Planned feature' },
        { id: 'dual', label: 'Dual Edge', hint: 'Planned feature' },
    ];

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Quick access centre</h3>
                    <p className='cc-card__subtitle'>Only working destinations open. Planned tools are marked.</p>
                </div>
            </div>
            <div className='cc-quick'>
                {items.map(item => {
                    const is_ready = !!item.action;
                    return is_ready ? (
                        <button key={item.id} type='button' className='cc-quick__card' onClick={item.action}>
                            <span className='cc-quick__label'>{item.label}</span>
                            <span className='cc-quick__hint'>{item.hint}</span>
                        </button>
                    ) : (
                        <div key={item.id} className='cc-quick__card is-disabled' aria-disabled='true'>
                            <span className='cc-quick__label'>{item.label}</span>
                            <span className='cc-quick__hint'>{item.hint}</span>
                            <span className='cc-quick__badge'>Coming soon</span>
                        </div>
                    );
                })}
            </div>
        </div>
    );
};

type TIntelligenceProps = {
    markets: TMarket[];
    ticks: Record<string, TTick>;
    status: CONNECTION_STATUS;
};

export const MarketIntelligence = ({ markets, ticks, status }: TIntelligenceProps) => {
    const tick_values = Object.values(ticks);
    const last_epoch = tick_values.length ? Math.max(...tick_values.map(tick => tick.epoch)) : null;
    const live_count = tick_values.length;

    const rows = [
        { label: 'Available markets', value: String(markets.length) },
        { label: 'Markets receiving ticks', value: status === CONNECTION_STATUS.OPENED ? String(live_count) : '—' },
        { label: 'Last received tick', value: describeTickAge(last_epoch) },
        { label: 'Market data freshness', value: describeFreshness(last_epoch) },
        { label: 'Connection health', value: connectionLabel(status) },
    ];

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Market intelligence</h3>
                    <p className='cc-card__subtitle'>Subscription health from the live socket.</p>
                </div>
            </div>
            <dl className='cc-kv cc-kv--compact'>
                {rows.map(row => (
                    <div key={row.label}>
                        <dt>{row.label}</dt>
                        <dd>{row.value}</dd>
                    </div>
                ))}
            </dl>
            <p className='cc-note'>Freshness describes the last tick only. It is not a forecast of the next tick.</p>
        </div>
    );
};

type TSystemActivityProps = {
    events: TSessionEvent[];
    journal: JournalStore;
};

export const SystemActivity = ({ events, journal }: TSystemActivityProps) => {
    const messages = journal.unfiltered_messages.slice(0, 8);

    return (
        <div className='cc-card'>
            <div className='cc-card__header'>
                <div>
                    <h3 className='cc-card__title'>Recent system activity</h3>
                    <p className='cc-card__subtitle'>Observed events and journal entries from this session.</p>
                </div>
            </div>

            <ul className='cc-timeline'>
                {events.map(event => (
                    <li key={event.id} className='cc-timeline__item'>
                        <span className={`cc-timeline__dot cc-timeline__dot--${event.tone}`} />
                        <span className='cc-timeline__label'>{event.label}</span>
                        <span className='cc-timeline__time'>{new Date(event.time).toLocaleTimeString()}</span>
                    </li>
                ))}
                {messages.map(message => (
                    <li key={message.unique_id} className='cc-timeline__item'>
                        <span
                            className={`cc-timeline__dot cc-timeline__dot--${
                                message.message_type === 'error' ? 'warning' : 'info'
                            }`}
                        />
                        <span className='cc-timeline__label'>
                            {typeof message.message === 'string' ? message.message : message.message.message}
                        </span>
                        <span className='cc-timeline__time'>{message.time || message.date || ''}</span>
                    </li>
                ))}
            </ul>
            {!events.length && !messages.length && <p className='cc-empty'>No system events yet in this session.</p>}
            <p className='cc-note'>Connection changes are listed only while this page stays open.</p>
        </div>
    );
};
