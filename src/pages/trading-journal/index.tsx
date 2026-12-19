import React from 'react';
import { localize } from '@deriv-com/translations';
import '@/pages/trading-tools/trading-tools.scss';
import { formatMoney } from '@/pages/trading-tools/trading-tools-utils';
import { AccountStrip, Alert, ConfirmDialog, StatusPill } from '@/pages/trading-tools/components/trade-controls';
import DisplayAmount from '@/components/display-amount/display-amount';
import { useTradingSession } from '@/pages/trading-tools/use-trading-session';
import {
    BALANCE_SOURCE_LABELS,
    calculateTradeMetrics,
    cumulativeSeries,
    dailyPerformance,
    filterTrades,
    findActiveSession,
    formatDateTime,
    formatDuration,
    growthPercentage,
    OUTCOME_LABELS,
    performanceBy,
    sessionsToCsv,
    summariseSession,
    TJournalFilters,
    TJournalTrade,
    tradesToCsv,
    uniqueSorted,
} from './journal-utils';
import {
    addManualEntry,
    deleteManualEntry,
    downloadTextFile,
    endJournalSession,
    getJournalScope,
    startJournalSession,
    updateManualEntry,
    updateTradeNotes,
    useJournalData,
    TManualEntryInput,
} from './journal-store';
import { ensureJournalContractWatcher, initJournalCapture, reconcileOpenTrades } from './journal-capture';
import {
    DailyBars,
    DistributionBars,
    GroupTable,
    SessionBars,
    Sparkline,
} from './journal-charts';
import {
    ManualEntryDialog,
    NotesDialog,
    SessionDetailDialog,
    SessionEndDialog,
    SessionStartDialog,
    emptyManualEntry,
    manualEntryFromTrade,
} from './journal-dialogs';
import './journal.scss';

const SOURCE_FILTERS = [
    { value: 'all', label: 'All sources' },
    { value: 'manual-trader', label: 'Manual Trader' },
    { value: 'bulk-trader', label: 'Bulk Trader' },
    { value: 'bot-builder', label: 'Bot Builder' },
    { value: 'manual-entry', label: 'Manual Entry' },
];

const TradingJournal = () => {
    const session = useTradingSession();
    const { is_logged_in, is_connected, balance, currency, loginid, connection } = session;
    const account = getJournalScope(loginid);
    const data = useJournalData(account);

    const [clock, setClock] = React.useState(() => Date.now());
    const [filters, setFilters] = React.useState<TJournalFilters>({
        from: '',
        to: '',
        market: 'all',
        contract_type: 'all',
        source: 'all',
        session_id: 'all',
    });
    const [start_open, setStart_open] = React.useState(false);
    const [end_open, setEnd_open] = React.useState(false);
    const [session_error, setSessionError] = React.useState('');
    const [session_busy, setSessionBusy] = React.useState(false);
    const [manual_open, setManual_open] = React.useState(false);
    const [manual_mode, setManual_mode] = React.useState<'add' | 'edit'>('add');
    const [manual_trade_id, setManualTradeId] = React.useState<string | null>(null);
    const [manual_initial, setManualInitial] = React.useState<TManualEntryInput>(emptyManualEntry);
    const [manual_error, setManualError] = React.useState('');
    const [notes_trade, setNotesTrade] = React.useState<TJournalTrade | null>(null);
    const [notes_error, setNotesError] = React.useState('');
    const [delete_trade, setDeleteTrade] = React.useState<TJournalTrade | null>(null);
    const [detail_session_id, setDetailSessionId] = React.useState<string | null>(null);
    const [reconcile_note, setReconcileNote] = React.useState('');

    React.useEffect(() => {
        initJournalCapture();
        ensureJournalContractWatcher();
    }, []);

    React.useEffect(() => {
        const timer = window.setInterval(() => setClock(Date.now()), 30000);
        return () => window.clearInterval(timer);
    }, []);

    React.useEffect(() => {
        if (!is_connected || !is_logged_in) return;
        let cancelled = false;
        reconcileOpenTrades(account)
            .then(updated => {
                if (!cancelled && updated > 0) {
                    setReconcileNote(
                        localize('Updated open contracts from Deriv:') + ` ${updated}`
                    );
                }
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [account, is_connected, is_logged_in]);

    const active_session = findActiveSession(data.sessions, account);
    const deriv_balance = is_logged_in && is_connected && balance > 0 ? balance : null;
    const journal_currency = active_session?.currency ?? data.trades[0]?.currency ?? currency;

    const active_summary = active_session
        ? summariseSession(active_session, data.trades, {
              latest_balance: deriv_balance ?? undefined,
              now: clock,
          })
        : null;

    const filtered_trades = filterTrades(data.trades, filters);
    const metrics = calculateTradeMetrics(filtered_trades, journal_currency);

    const session_summaries = data.sessions.map(item =>
        summariseSession(item, data.trades, {
            latest_balance: item.id === active_session?.id ? deriv_balance ?? undefined : undefined,
            now: clock,
        })
    );

    const detail_summary = detail_session_id
        ? session_summaries.find(item => item.session.id === detail_session_id) ?? null
        : null;
    const detail_trades = detail_session_id
        ? data.trades.filter(trade => trade.session_id === detail_session_id)
        : [];

    const markets = uniqueSorted(data.trades.map(trade => trade.symbol));
    const contract_types = uniqueSorted(data.trades.map(trade => trade.contract_type));
    const market_groups = performanceBy(filtered_trades, 'symbol');
    const contract_groups = performanceBy(filtered_trades, 'contract_type');
    const cumulative = cumulativeSeries(filtered_trades);
    const daily = dailyPerformance(filtered_trades);
    const growth_rows = session_summaries.filter(
        item => item.session.status === 'completed' && growthPercentage(item.session.starting_balance, item.session.ending_balance) !== null
    );

    const filtered_sessions = session_summaries.filter(item => {
        const from = filters.from ? new Date(`${filters.from}T00:00:00`).getTime() : null;
        const to = filters.to ? new Date(`${filters.to}T23:59:59`).getTime() : null;
        if (from !== null && item.session.started_at < from) return false;
        if (to !== null && item.session.started_at > to) return false;
        return true;
    });

    const setFilter = (key: keyof TJournalFilters, value: string) => {
        setFilters(previous => ({ ...previous, [key]: value }));
    };

    const startSession = (input: { starting_balance: number | null; starting_balance_source: 'deriv' | 'manual' | 'unavailable' }) => {
        setSessionBusy(true);
        const result = startJournalSession(account, {
            account,
            currency,
            starting_balance: input.starting_balance,
            starting_balance_source: input.starting_balance_source,
        });
        setSessionBusy(false);
        if (!result.ok) {
            setSessionError(result.error);
            return;
        }
        setSessionError('');
        setStart_open(false);
    };

    const endSession = (input: { ending_balance: number | null; ending_balance_source: 'deriv' | 'manual' | 'unavailable' }) => {
        setSessionBusy(true);
        const result = endJournalSession(account, {
            ending_balance: input.ending_balance,
            ending_balance_source: input.ending_balance_source,
        });
        setSessionBusy(false);
        if (!result.ok) {
            setSessionError(result.error);
            return;
        }
        setSessionError('');
        setEnd_open(false);
    };

    const openAddManual = () => {
        setManual_mode('add');
        setManualTradeId(null);
        setManualInitial(emptyManualEntry());
        setManualError('');
        setManual_open(true);
    };

    const openEditManual = (trade: TJournalTrade) => {
        setManual_mode('edit');
        setManualTradeId(trade.id);
        setManualInitial(manualEntryFromTrade(trade));
        setManualError('');
        setManual_open(true);
    };

    const saveManual = (input: TManualEntryInput) => {
        const result =
            manual_mode === 'add'
                ? addManualEntry(account, input, journal_currency)
                : updateManualEntry(account, manual_trade_id ?? '', input);
        if (!result.ok) {
            setManualError(result.error);
            return;
        }
        setManualError('');
        setManual_open(false);
    };

    const saveNotes = (notes: string, tags: string) => {
        if (!notes_trade) return;
        const saved = updateTradeNotes(account, notes_trade.id, notes, tags);
        if (!saved) {
            setNotesError(localize('The notes were not saved. Storage may be full or blocked.'));
            return;
        }
        setNotesError('');
        setNotesTrade(null);
    };

    const confirmDelete = () => {
        if (!delete_trade) return;
        const result = deleteManualEntry(account, delete_trade.id);
        if (!result.ok) {
            setDeleteTrade(null);
            setReconcileNote(result.error);
            return;
        }
        setDeleteTrade(null);
    };

    const exportTrades = () => {
        downloadTextFile(
            `davies-journal-trades-${account}-${new Date().toISOString().slice(0, 10)}.csv`,
            tradesToCsv(filtered_trades)
        );
    };

    const exportSessions = () => {
        downloadTextFile(
            `davies-journal-sessions-${account}-${new Date().toISOString().slice(0, 10)}.csv`,
            sessionsToCsv(filtered_sessions)
        );
    };

    const is_empty = data.trades.length === 0 && data.sessions.length === 0;
    const masked_loginid = loginid
        ? loginid.length > 6
            ? `${loginid.slice(0, 3)}${'•'.repeat(Math.max(3, loginid.length - 5))}${loginid.slice(-2)}`
            : loginid
        : '—';

    return (
        <div className='trading-journal'>
            <header className='tj-head'>
                <div className='tj-head__titles'>
                    <h2>{localize('My Trading Journal')}</h2>
                    <p>
                        {localize('Your sessions, trades and results for this account. Saved in this browser only.')}
                    </p>
                </div>
                <div className='tj-head__actions'>
                    <button type='button' className='tj-button' onClick={exportTrades} disabled={!filtered_trades.length}>
                        {localize('Export trades CSV')}
                    </button>
                    <button type='button' className='tj-button' onClick={exportSessions} disabled={!data.sessions.length}>
                        {localize('Export sessions CSV')}
                    </button>
                </div>
            </header>

            <div className='tj-body'>
                <AccountStrip
                    loginid={loginid}
                    balance={balance}
                    currency={currency}
                    connection_label={connection.label}
                    connection_tone={connection.tone}
                    is_logged_in={is_logged_in}
                >
                    <div className='tt-account__fact'>
                        <span>{localize('Journal')}</span>
                        <strong>{account === 'guest' ? localize('Guest (this browser)') : account}</strong>
                    </div>
                </AccountStrip>

                <section className='tj-overview' aria-label={localize('Account overview')}>
                    <div className='tj-overview__fact'>
                        <span>{localize('Account')}</span>
                        <strong>{masked_loginid}</strong>
                    </div>
                    <div className='tj-overview__fact'>
                        <span>{localize('Native balance')}</span>
                        <strong>{is_logged_in ? formatMoney(balance, currency) : '—'}</strong>
                    </div>
                    <div className='tj-overview__fact'>
                        <span>{localize('Connection')}</span>
                        <strong>{connection.label}</strong>
                    </div>
                    <div className='tj-overview__fact'>
                        <span>{localize('Journal status')}</span>
                        <strong>
                            {data.trades.length} {localize('trades')} · {data.sessions.length} {localize('sessions')}
                        </strong>
                    </div>
                </section>

                {!is_logged_in && (
                    <Alert tone='info' title={localize('Guest journal')}>
                        {localize(
                            'Log in to keep a journal for a Deriv account. Guest records stay in this browser and do not sync to other devices.'
                        )}
                    </Alert>
                )}
                {is_logged_in && !is_connected && (
                    <Alert tone='warn' title={localize('Deriv is not connected')}>
                        {localize(
                            'Live balances cannot be read now. You can still enter balances yourself, and saved records stay available.'
                        )}
                    </Alert>
                )}
                {reconcile_note && (
                    <Alert tone='info' title={localize('Journal update')}>
                        {reconcile_note}
                    </Alert>
                )}

                {is_empty && (
                    <section className='tj-card' aria-label={localize('Journal start')}>
                        <h3>{localize('Your journal is empty')}</h3>
                        <p className='tj-note'>
                            {localize(
                                'Start a session to record the balance. Trades bought in Manual Trader, Bulk Trader or Bot Builder appear here automatically. You can also add a Manual Entry.'
                            )}
                        </p>
                        <div className='tj-actions'>
                            <button type='button' className='tj-button tj-button--primary' onClick={() => { setSessionError(''); setStart_open(true); }}>
                                {localize('Start session')}
                            </button>
                            <button type='button' className='tj-button' onClick={openAddManual}>
                                {localize('Add manual entry')}
                            </button>
                        </div>
                    </section>
                )}

                <div className='tj-grid tj-grid--session'>
                    <section className='tj-card tj-card--session' aria-label={localize('Active session')}>
                        <header className='tj-card__head'>
                            <h3>{localize('Active session')}</h3>
                            <StatusPill tone={active_session ? 'success' : 'muted'}>
                                {active_session ? localize('Active') : localize('No active session')}
                            </StatusPill>
                        </header>

                        {!active_session && (
                            <>
                                <p className='tj-note'>
                                    {localize(
                                        'A session records the starting balance, the trades and the final result. Starting a session does not trade for you.'
                                    )}
                                </p>
                                <div className='tj-actions'>
                                    <button
                                        type='button'
                                        className='tj-button tj-button--primary'
                                        onClick={() => {
                                            setSessionError('');
                                            setStart_open(true);
                                        }}
                                    >
                                        {localize('Start session')}
                                    </button>
                                </div>
                            </>
                        )}

                        {active_session && active_summary && (
                            <>
                                <dl className='tj-tiles'>
                                    <div>
                                        <dt>{localize('Starting balance')}</dt>
                                        <dd>
                                            {active_session.starting_balance === null
                                                ? localize('Unavailable')
                                                : formatMoney(active_session.starting_balance, journal_currency)}
                                            <small>
                                                {BALANCE_SOURCE_LABELS[active_session.starting_balance_source]}
                                            </small>
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Latest known balance')}</dt>
                                        <dd>
                                            {deriv_balance === null
                                                ? localize('Unavailable')
                                                : formatMoney(deriv_balance, journal_currency)}
                                            <small>
                                                {deriv_balance === null
                                                    ? localize('Deriv did not send a balance')
                                                    : localize('From Deriv')}
                                            </small>
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Realised profit or loss')}</dt>
                                        <dd className={active_summary.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(active_summary.realised_pl, journal_currency)}
                                            <DisplayAmount amount={active_summary.realised_pl} currency={journal_currency} />
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Completed trades')}</dt>
                                        <dd>
                                            {active_summary.completed}
                                            <small>
                                                {active_summary.open_trades} {localize('still open')}
                                            </small>
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Wins / losses')}</dt>
                                        <dd>
                                            {active_summary.wins} / {active_summary.losses}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Win rate')}</dt>
                                        <dd>{active_summary.win_rate === null ? '—' : `${active_summary.win_rate}%`}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Session duration')}</dt>
                                        <dd>{formatDuration(active_summary.duration_ms)}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Growth or reduction')}</dt>
                                        <dd className={(active_summary.growth ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {active_summary.growth === null ? '—' : `${active_summary.growth}%`}
                                            <small>{localize('From the starting balance')}</small>
                                        </dd>
                                    </div>
                                </dl>

                                <div className='tj-actions'>
                                    <button
                                        type='button'
                                        className='tj-button tj-button--primary'
                                        onClick={() => {
                                            setSessionError('');
                                            setEnd_open(true);
                                        }}
                                    >
                                        {localize('End session')}
                                    </button>
                                    <span className='tj-note'>
                                        {localize('Started')} {formatDateTime(active_session.started_at)}
                                    </span>
                                </div>
                            </>
                        )}
                    </section>

                    <section className='tj-card' aria-label={localize('Journal overview')}>
                        <header className='tj-card__head'>
                            <h3>{localize('Overview')}</h3>
                            <StatusPill tone='muted'>
                                {filtered_trades.length} {localize('in view')}
                            </StatusPill>
                        </header>
                        <dl className='tj-tiles tj-tiles--two'>
                            <div>
                                <dt>{localize('Completed trades')}</dt>
                                <dd>{metrics.completed}</dd>
                            </div>
                            <div>
                                <dt>{localize('Win rate')}</dt>
                                <dd>{metrics.win_rate === null ? '—' : `${metrics.win_rate}%`}</dd>
                            </div>
                            <div>
                                <dt>{localize('Realised profit or loss')}</dt>
                                <dd className={metrics.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                                    {formatMoney(metrics.realised_pl, journal_currency)}
                                    <DisplayAmount amount={metrics.realised_pl} currency={journal_currency} />
                                </dd>
                            </div>
                            <div>
                                <dt>{localize('Open trades')}</dt>
                                <dd>{metrics.open}</dd>
                            </div>
                            <div>
                                <dt>{localize('Average win')}</dt>
                                <dd>
                                    {metrics.average_win === null ? '—' : formatMoney(metrics.average_win, journal_currency)}
                                    {metrics.average_win !== null && (
                                        <DisplayAmount amount={metrics.average_win} currency={journal_currency} />
                                    )}
                                </dd>
                            </div>
                            <div>
                                <dt>{localize('Average loss')}</dt>
                                <dd>
                                    {metrics.average_loss === null ? '—' : formatMoney(metrics.average_loss, journal_currency)}
                                    {metrics.average_loss !== null && (
                                        <DisplayAmount amount={metrics.average_loss} currency={journal_currency} />
                                    )}
                                </dd>
                            </div>
                            <div>
                                <dt>{localize('Largest win')}</dt>
                                <dd>
                                    {metrics.largest_win === null ? '—' : formatMoney(metrics.largest_win, journal_currency)}
                                    {metrics.largest_win !== null && (
                                        <DisplayAmount amount={metrics.largest_win} currency={journal_currency} />
                                    )}
                                </dd>
                            </div>
                            <div>
                                <dt>{localize('Largest loss')}</dt>
                                <dd>
                                    {metrics.largest_loss === null ? '—' : formatMoney(metrics.largest_loss, journal_currency)}
                                    {metrics.largest_loss !== null && (
                                        <DisplayAmount amount={metrics.largest_loss} currency={journal_currency} />
                                    )}
                                </dd>
                            </div>
                        </dl>
                        {metrics.other_currency_count > 0 && (
                            <p className='tj-note'>
                                {metrics.other_currency_count}{' '}
                                {localize('records in another currency are not added to these totals.')}
                            </p>
                        )}
                        {metrics.wins + metrics.losses > 0 && (
                            <p className='tj-note'>
                                {localize('Win rate = won trades ÷ (won + lost trades). Open and sold trades are excluded.')}
                            </p>
                        )}
                    </section>
                </div>

                <section className='tj-card' aria-label={localize('Filters')}>
                    <header className='tj-card__head'>
                        <h3>{localize('Filters')}</h3>
                        <button
                            type='button'
                            className='tj-button tj-button--small'
                            onClick={() =>
                                setFilters({
                                    from: '',
                                    to: '',
                                    market: 'all',
                                    contract_type: 'all',
                                    source: 'all',
                                    session_id: 'all',
                                })
                            }
                        >
                            {localize('Reset filters')}
                        </button>
                    </header>
                    <div className='tj-filters'>
                        <label className='tj-field'>
                            <span>{localize('From')}</span>
                            <input
                                type='date'
                                className='tj-input'
                                value={filters.from ?? ''}
                                onChange={event => setFilter('from', event.target.value)}
                            />
                        </label>
                        <label className='tj-field'>
                            <span>{localize('To')}</span>
                            <input
                                type='date'
                                className='tj-input'
                                value={filters.to ?? ''}
                                onChange={event => setFilter('to', event.target.value)}
                            />
                        </label>
                        <label className='tj-field'>
                            <span>{localize('Market')}</span>
                            <select
                                className='tj-input'
                                value={filters.market ?? 'all'}
                                onChange={event => setFilter('market', event.target.value)}
                            >
                                <option value='all'>{localize('All markets')}</option>
                                {markets.map(market => (
                                    <option key={market} value={market}>
                                        {market}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='tj-field'>
                            <span>{localize('Contract type')}</span>
                            <select
                                className='tj-input'
                                value={filters.contract_type ?? 'all'}
                                onChange={event => setFilter('contract_type', event.target.value)}
                            >
                                <option value='all'>{localize('All contract types')}</option>
                                {contract_types.map(type => (
                                    <option key={type} value={type}>
                                        {type}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='tj-field'>
                            <span>{localize('Source')}</span>
                            <select
                                className='tj-input'
                                value={filters.source ?? 'all'}
                                onChange={event => setFilter('source', event.target.value)}
                            >
                                {SOURCE_FILTERS.map(item => (
                                    <option key={item.value} value={item.value}>
                                        {item.label}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className='tj-field'>
                            <span>{localize('Session')}</span>
                            <select
                                className='tj-input'
                                value={filters.session_id ?? 'all'}
                                onChange={event => setFilter('session_id', event.target.value)}
                            >
                                <option value='all'>{localize('All sessions')}</option>
                                {data.sessions.map(item => (
                                    <option key={item.id} value={item.id}>
                                        {formatDateTime(item.started_at)}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                </section>

                <section className='tj-card' aria-label={localize('Performance analytics')}>
                    <header className='tj-card__head'>
                        <h3>{localize('Performance analytics')}</h3>
                        <span className='tj-note'>{localize('From the records in view')}</span>
                    </header>
                    <div className='tj-analytics'>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Cumulative realised profit or loss')}</h4>
                            <Sparkline
                                points={cumulative}
                                currency={journal_currency}
                                label={localize('Cumulative realised profit or loss')}
                            />
                        </div>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Daily profit or loss')}</h4>
                            <DailyBars points={daily} currency={journal_currency} />
                        </div>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Win and loss distribution')}</h4>
                            <DistributionBars
                                wins={metrics.wins}
                                losses={metrics.losses}
                                sold={metrics.sold}
                                open={metrics.open}
                            />
                        </div>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Account growth by session')}</h4>
                            {growth_rows.length === 0 ? (
                                <div className='tj-chart-empty'>
                                    <strong>{localize('No completed balance pairs')}</strong>
                                    <p>{localize('A session needs a starting balance and a closing balance.')}</p>
                                </div>
                            ) : (
                                <div className='tj-mini-table'>
                                    <div className='tj-mini-table__row is-head'>
                                        <span>{localize('Session')}</span>
                                        <span>{localize('Start')}</span>
                                        <span>{localize('End')}</span>
                                        <span>{localize('Growth')}</span>
                                    </div>
                                    {growth_rows.slice(0, 8).map(item => {
                                        const growth = growthPercentage(
                                            item.session.starting_balance,
                                            item.session.ending_balance
                                        );
                                        return (
                                            <div className='tj-mini-table__row' key={item.session.id}>
                                                <span>{formatDateTime(item.session.started_at)}</span>
                                                <span>
                                                    {formatMoney(item.session.starting_balance, item.session.currency)}
                                                </span>
                                                <span>
                                                    {formatMoney(item.session.ending_balance, item.session.currency)}
                                                </span>
                                                <span className={(growth ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                                    {growth === null ? '—' : `${growth}%`}
                                                </span>
                                            </div>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Performance by market')}</h4>
                            <GroupTable
                                groups={market_groups}
                                currency={journal_currency}
                                empty_title={localize('No market results yet')}
                            />
                        </div>
                        <div className='tj-analytics__block'>
                            <h4>{localize('Performance by contract type')}</h4>
                            <GroupTable
                                groups={contract_groups}
                                currency={journal_currency}
                                empty_title={localize('No contract results yet')}
                            />
                        </div>
                        <div className='tj-analytics__block tj-analytics__block--wide'>
                            <h4>{localize('Session comparison')}</h4>
                            <SessionBars summaries={filtered_sessions} currency={journal_currency} />
                        </div>
                    </div>
                </section>

                <section className='tj-card' aria-label={localize('Trade history')}>
                    <header className='tj-card__head'>
                        <h3>
                            {localize('Trade history')} ({filtered_trades.length})
                        </h3>
                        <div className='tj-actions tj-actions--inline'>
                            <button type='button' className='tj-button tj-button--small' onClick={openAddManual}>
                                {localize('Add manual entry')}
                            </button>
                            <button
                                type='button'
                                className='tj-button tj-button--small'
                                onClick={exportTrades}
                                disabled={!filtered_trades.length}
                            >
                                {localize('Export CSV')}
                            </button>
                        </div>
                    </header>

                    {!filtered_trades.length && (
                        <div className='tj-empty'>
                            <strong>{localize('No trades in this view')}</strong>
                            <p>
                                {data.trades.length
                                    ? localize('Change the filters to see more records.')
                                    : localize('Trades appear here after a purchase in this app, or when you add a Manual Entry.')}
                            </p>
                        </div>
                    )}

                    {filtered_trades.length > 0 && (
                        <div className='tj-table-wrap'>
                            <table className='tj-table'>
                                <thead>
                                    <tr>
                                        <th>{localize('Time')}</th>
                                        <th>{localize('Contract ID')}</th>
                                        <th>{localize('Source')}</th>
                                        <th>{localize('Market')}</th>
                                        <th>{localize('Contract')}</th>
                                        <th>{localize('Buy')}</th>
                                        <th>{localize('Payout')}</th>
                                        <th>{localize('Profit or loss')}</th>
                                        <th>{localize('Outcome')}</th>
                                        <th>{localize('Notes')}</th>
                                        <th>{localize('Actions')}</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {filtered_trades.map(trade => (
                                        <tr key={trade.id}>
                                            <td>
                                                {formatDateTime(trade.entry_at)}
                                                {trade.exit_at && (
                                                    <small className='tj-table__sub'>
                                                        {localize('Exit')} {formatDateTime(trade.exit_at)}
                                                    </small>
                                                )}
                                            </td>
                                            <td>{trade.contract_id ?? '—'}</td>
                                            <td>
                                                <span className='tj-source'>{SOURCE_FILTERS.find(item => item.value === trade.source)?.label ?? trade.source}</span>
                                                {trade.verified ? (
                                                    <span className='tj-verified'>{localize('Deriv')}</span>
                                                ) : (
                                                    <span className='tj-manual'>{localize('Manual')}</span>
                                                )}
                                            </td>
                                            <td className='tj-table__market'>{trade.symbol || '—'}</td>
                                            <td>{trade.contract_type || '—'}</td>
                                            <td>{trade.buy_price === null ? '—' : formatMoney(trade.buy_price, trade.currency)}</td>
                                            <td>{trade.payout === null ? '—' : formatMoney(trade.payout, trade.currency)}</td>
                                            <td className={trade.profit === null ? '' : trade.profit >= 0 ? 'is-up' : 'is-down'}>
                                                {trade.profit === null ? '—' : formatMoney(trade.profit, trade.currency)}
                                            </td>
                                            <td>
                                                <span className={`tj-outcome is-${trade.outcome}`}>
                                                    {OUTCOME_LABELS[trade.outcome]}
                                                </span>
                                            </td>
                                            <td className='tj-table__notes'>
                                                {trade.notes || '—'}
                                                {trade.tags.length > 0 && (
                                                    <small className='tj-table__sub'>{trade.tags.join(', ')}</small>
                                                )}
                                            </td>
                                            <td>
                                                <div className='tj-row-actions'>
                                                    <button
                                                        type='button'
                                                        className='tj-link'
                                                        onClick={() => {
                                                            setNotesError('');
                                                            setNotesTrade(trade);
                                                        }}
                                                    >
                                                        {localize('Notes')}
                                                    </button>
                                                    {!trade.verified && (
                                                        <>
                                                            <button
                                                                type='button'
                                                                className='tj-link'
                                                                onClick={() => openEditManual(trade)}
                                                            >
                                                                {localize('Edit')}
                                                            </button>
                                                            <button
                                                                type='button'
                                                                className='tj-link is-danger'
                                                                onClick={() => setDeleteTrade(trade)}
                                                            >
                                                                {localize('Delete')}
                                                            </button>
                                                        </>
                                                    )}
                                                </div>
                                            </td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    )}

                    <div className='tj-cards-list'>
                        {filtered_trades.map(trade => (
                            <article className='tj-trade-card' key={trade.id}>
                                <div className='tj-trade-card__head'>
                                    <strong>{trade.symbol || localize('Unknown market')}</strong>
                                    <span className={`tj-outcome is-${trade.outcome}`}>
                                        {OUTCOME_LABELS[trade.outcome]}
                                    </span>
                                </div>
                                <p className='tj-note'>
                                    {SOURCE_FILTERS.find(item => item.value === trade.source)?.label} ·{' '}
                                    {formatDateTime(trade.entry_at)}
                                    {trade.contract_id ? ` · ${localize('Contract')} ${trade.contract_id}` : ''}
                                    {trade.exit_at ? ` · ${localize('Exit')} ${formatDateTime(trade.exit_at)}` : ''}
                                </p>
                                {(trade.notes || trade.tags.length > 0) && (
                                    <p className='tj-note'>
                                        {trade.notes}
                                        {trade.tags.length > 0 ? ` [${trade.tags.join(', ')}]` : ''}
                                    </p>
                                )}
                                <dl className='tj-trade-card__facts'>
                                    <div>
                                        <dt>{localize('Contract')}</dt>
                                        <dd>{trade.contract_type || '—'}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Stake')}</dt>
                                        <dd>{trade.buy_price === null ? '—' : formatMoney(trade.buy_price, trade.currency)}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Profit or loss')}</dt>
                                        <dd className={trade.profit === null ? '' : trade.profit >= 0 ? 'is-up' : 'is-down'}>
                                            {trade.profit === null ? '—' : formatMoney(trade.profit, trade.currency)}
                                        </dd>
                                    </div>
                                </dl>
                                <div className='tj-row-actions'>
                                    <button
                                        type='button'
                                        className='tj-link'
                                        onClick={() => {
                                            setNotesError('');
                                            setNotesTrade(trade);
                                        }}
                                    >
                                        {localize('Notes')}
                                    </button>
                                    {!trade.verified && (
                                        <>
                                            <button type='button' className='tj-link' onClick={() => openEditManual(trade)}>
                                                {localize('Edit')}
                                            </button>
                                            <button
                                                type='button'
                                                className='tj-link is-danger'
                                                onClick={() => setDeleteTrade(trade)}
                                            >
                                                {localize('Delete')}
                                            </button>
                                        </>
                                    )}
                                </div>
                            </article>
                        ))}
                    </div>
                </section>

                <section className='tj-card' aria-label={localize('Session history')}>
                    <header className='tj-card__head'>
                        <h3>
                            {localize('Session history')} ({filtered_sessions.length})
                        </h3>
                        <button
                            type='button'
                            className='tj-button tj-button--small'
                            onClick={exportSessions}
                            disabled={!filtered_sessions.length}
                        >
                            {localize('Export sessions CSV')}
                        </button>
                    </header>

                    {!filtered_sessions.length && (
                        <div className='tj-empty'>
                            <strong>{localize('No sessions yet')}</strong>
                            <p>{localize('Start a session to build a history.')}</p>
                        </div>
                    )}

                    <div className='tj-sessions'>
                        {filtered_sessions.map(summary => (
                            <article className='tj-session-row' key={summary.session.id}>
                                <div className='tj-session-row__head'>
                                    <strong>{formatDateTime(summary.session.started_at)}</strong>
                                    <StatusPill tone={summary.session.status === 'active' ? 'success' : 'muted'}>
                                        {summary.session.status === 'active' ? localize('Active') : localize('Completed')}
                                    </StatusPill>
                                </div>
                                <dl className='tj-session-row__facts'>
                                    <div>
                                        <dt>{localize('Ended')}</dt>
                                        <dd>{summary.session.ended_at ? formatDateTime(summary.session.ended_at) : '—'}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Start balance')}</dt>
                                        <dd>
                                            {summary.session.starting_balance === null
                                                ? localize('Unavailable')
                                                : formatMoney(summary.session.starting_balance, summary.session.currency)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('End balance')}</dt>
                                        <dd>
                                            {summary.session.ending_balance === null
                                                ? localize('Unavailable')
                                                : formatMoney(summary.session.ending_balance, summary.session.currency)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Realised P/L')}</dt>
                                        <dd className={summary.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                                            {formatMoney(summary.realised_pl, summary.session.currency)}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Trades')}</dt>
                                        <dd>{summary.completed}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Wins / losses')}</dt>
                                        <dd>
                                            {summary.wins} / {summary.losses}
                                        </dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Win rate')}</dt>
                                        <dd>{summary.win_rate === null ? '—' : `${summary.win_rate}%`}</dd>
                                    </div>
                                    <div>
                                        <dt>{localize('Growth')}</dt>
                                        <dd className={(summary.growth ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                                            {summary.growth === null ? '—' : `${summary.growth}%`}
                                        </dd>
                                    </div>
                                </dl>
                                <div className='tj-row-actions'>
                                    <button
                                        type='button'
                                        className='tj-link'
                                        onClick={() => setDetailSessionId(summary.session.id)}
                                    >
                                        {localize('Open session')}
                                    </button>
                                </div>
                            </article>
                        ))}
                    </div>
                </section>

                <p className='tj-footnote'>
                    {localize(
                        'Records are saved in this browser for this account only. They do not sync across devices. Real Deriv trades and Manual Entries are labelled separately.'
                    )}
                </p>
            </div>

            <SessionStartDialog
                is_open={start_open}
                account={is_logged_in ? loginid : localize('Guest')}
                currency={currency}
                deriv_balance={deriv_balance}
                error={session_error}
                is_busy={session_busy}
                on_cancel={() => setStart_open(false)}
                on_confirm={startSession}
            />

            <SessionEndDialog
                is_open={end_open}
                session={active_session}
                deriv_balance={deriv_balance}
                summary={active_summary}
                error={session_error}
                is_busy={session_busy}
                on_cancel={() => setEnd_open(false)}
                on_confirm={endSession}
            />

            <ManualEntryDialog
                is_open={manual_open}
                mode={manual_mode}
                initial={manual_initial}
                currency={journal_currency}
                error={manual_error}
                is_busy={false}
                on_cancel={() => setManual_open(false)}
                on_confirm={saveManual}
            />

            <NotesDialog
                is_open={!!notes_trade}
                trade={notes_trade}
                error={notes_error}
                on_cancel={() => setNotesTrade(null)}
                on_confirm={saveNotes}
            />

            <ConfirmDialog
                is_open={!!delete_trade}
                title={localize('Delete this manual entry?')}
                confirm_label={localize('Delete entry')}
                on_cancel={() => setDeleteTrade(null)}
                on_confirm={confirmDelete}
            >
                <p className='tj-note'>
                    {localize('This removes your own record from this browser. It cannot be undone.')}
                </p>
                {delete_trade && (
                    <p className='tj-fact-line'>
                        {delete_trade.symbol || localize('Unknown market')} ·{' '}
                        {formatDateTime(delete_trade.entry_at)} ·{' '}
                        {delete_trade.profit === null
                            ? '—'
                            : formatMoney(delete_trade.profit, delete_trade.currency)}
                    </p>
                )}
            </ConfirmDialog>

            <SessionDetailDialog
                is_open={!!detail_summary}
                summary={detail_summary}
                trades={detail_trades}
                on_cancel={() => setDetailSessionId(null)}
            />
        </div>
    );
};

export default TradingJournal;
