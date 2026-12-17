import React from 'react';
import { localize } from '@deriv-com/translations';
import { buyProposal, requestProposal, TPurchase, TProposal } from '../trading-api';
import { contractStatusLabel, useContractStatuses } from '../use-contract-status';
import { useTradingSession } from '../use-trading-session';
import {
    addBulkTrade,
    createBulkTrade,
    duplicateBulkTrade,
    durationUnitLabel,
    formatMoney,
    getContractType,
    getDurationUnits,
    MAX_BULK_TRADES,
    needsPrediction,
    PurchaseGuard,
    removeBulkTrade,
    roundAmount,
    setBulkTradeCount,
    summariseBulkTrades,
    TBulkTrade,
    TInstrument,
    updateBulkTrade,
    validateBulkTrades,
} from '../trading-tools-utils';
import {
    AccountStrip,
    Alert,
    ConfirmDialog,
    ContractSelect,
    DurationInput,
    EmptyToolsState,
    Field,
    PredictionInput,
    StakeInput,
    StatusPill,
} from '../components/trade-controls';
import MarketSelect from '../components/market-select';

type TItemStatus = 'draft' | 'pending' | 'quoted' | 'quote_failed' | 'bought' | 'failed' | 'cancelled';

type TItemState = {
    status: TItemStatus;
    proposal?: TProposal;
    purchase?: TPurchase;
    error?: string;
};

const ITEM_LABELS: Record<TItemStatus, string> = {
    draft: 'Not quoted',
    pending: 'Working',
    quoted: 'Quoted',
    quote_failed: 'Quote failed',
    bought: 'Bought',
    failed: 'Failed',
    cancelled: 'Stopped',
};

const ITEM_TONES: Record<TItemStatus, 'draft' | 'ready' | 'pending' | 'success' | 'error' | 'muted'> = {
    draft: 'muted',
    pending: 'pending',
    quoted: 'ready',
    quote_failed: 'error',
    bought: 'success',
    failed: 'error',
    cancelled: 'muted',
};

const BulkTrader = () => {
    const session = useTradingSession();
    const { markets, is_connected, is_logged_in, balance, currency, loginid, connection } = session;

    const [mode, setMode] = React.useState<'prepare' | 'execute'>('prepare');
    const [trades, setTrades] = React.useState<TBulkTrade[]>(() => [createBulkTrade(1)]);
    const [items, setItems] = React.useState<Record<string, TItemState>>({});
    const [phase, setPhase] = React.useState<'prepare' | 'reviewing' | 'reviewed' | 'executing' | 'done'>('prepare');
    const [validation_errors, setValidationErrors] = React.useState<string[]>([]);
    const [trade_errors, setTradeErrors] = React.useState<Record<string, string[]>>({});
    const [review_open, setReviewOpen] = React.useState(false);
    const [is_busy, setBusy] = React.useState(false);
    const [is_stopping, setStopping] = React.useState(false);
    const [action_error, setActionError] = React.useState('');
    const [show_rows, setShowRows] = React.useState(false);
    const stop_ref = React.useRef(false);
    const guard = React.useRef(new PurchaseGuard());

    const options = { is_connected, is_logged_in, balance, currency };
    const summary = summariseBulkTrades(trades, options);
    const is_locked = phase === 'reviewing' || phase === 'executing';

    const purchased_ids = Object.values(items)
        .map(item => item.purchase?.contract_id)
        .filter((id): id is number => typeof id === 'number' && id > 0);
    const statuses = useContractStatuses(purchased_ids);

    // Give new rows a real market once the Deriv list arrives.
    React.useEffect(() => {
        if (!markets.length) return;
        const fallback = markets.find(item => item.is_open) ?? markets[0];
        setTrades(previous =>
            previous.some(trade => !trade.symbol)
                ? previous.map(trade => (trade.symbol ? trade : { ...trade, symbol: fallback.symbol }))
                : previous
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [markets]);

    const clearRunState = () => {
        setItems({});
        setPhase('prepare');
        setValidationErrors([]);
        setTradeErrors({});
        setActionError('');
        setStopping(false);
        stop_ref.current = false;
    };

    const editTrade = (id: string, patch: Partial<TInstrument>) => {
        if (is_locked) return;
        setTrades(previous => updateBulkTrade(previous, id, patch));
        clearRunState();
    };

    const changeContractType = (id: string, contract_type: string) => {
        const units = getDurationUnits(contract_type);
        const trade = trades.find(item => item.id === id);
        const duration_unit = trade && units.includes(trade.duration_unit) ? trade.duration_unit : units[0];
        editTrade(id, { contract_type, duration_unit });
    };

    const addTrade = () => {
        if (is_locked) return;
        setTrades(previous =>
            addBulkTrade(previous, {
                symbol: previous[previous.length - 1]?.symbol ?? '',
                contract_type: previous[previous.length - 1]?.contract_type ?? 'CALL',
            })
        );
        clearRunState();
    };

    const copyTrade = (id: string) => {
        if (is_locked) return;
        setTrades(previous => duplicateBulkTrade(previous, id));
        clearRunState();
    };

    const dropTrade = (id: string) => {
        if (is_locked) return;
        setTrades(previous => removeBulkTrade(previous, id));
        clearRunState();
    };

    const changeTradeCount = (raw: string) => {
        if (is_locked || !raw.trim()) return;
        const value = Number(raw);
        if (!Number.isFinite(value)) return;
        setTrades(previous => setBulkTradeCount(previous, value));
        clearRunState();
    };

    const shared = trades[0];

    const applyToAll = (patch: Partial<TInstrument>) => {
        if (is_locked) return;
        setTrades(previous => previous.map(trade => ({ ...trade, ...patch })));
        clearRunState();
    };

    const changeSharedContractType = (contract_type: string) => {
        const units = getDurationUnits(contract_type);
        const duration_unit = shared && units.includes(shared.duration_unit) ? shared.duration_unit : units[0];
        applyToAll({ contract_type, duration_unit });
    };

    const validateOnly = () => {
        const result = validateBulkTrades(trades, options);
        setValidationErrors(
            result.ok
                ? []
                : result.errors.filter(error => !error.includes('configuration has a problem'))
        );
        setTradeErrors(result.trade_errors);
        setPhase(result.ok ? 'reviewed' : 'prepare');
        setActionError('');
    };

    const reviewAndQuote = async () => {
        const validation = validateBulkTrades(trades, options);
        if (!validation.ok) {
            setValidationErrors(validation.errors);
            setTradeErrors(validation.trade_errors);
            setPhase('prepare');
            return;
        }
        setValidationErrors([]);
        setTradeErrors({});
        setActionError('');
        setBusy(true);
        setStopping(false);
        stop_ref.current = false;
        setPhase('reviewing');

        const next_items: Record<string, TItemState> = {};
        setItems({});

        for (const trade of trades) {
            if (stop_ref.current) break;
            next_items[trade.id] = { status: 'pending' };
            setItems({ ...next_items });
            const result = await requestProposal(trade, currency);
            next_items[trade.id] = result.ok
                ? { status: 'quoted', proposal: result.proposal }
                : { status: 'quote_failed', error: result.error };
            setItems({ ...next_items });
        }

        setBusy(false);
        setPhase('reviewed');
        if (stop_ref.current) {
            setActionError(localize('The batch stopped before the trades were sent.'));
            return;
        }
        const quoted = Object.values(next_items).some(item => item.status === 'quoted');
        if (quoted) setReviewOpen(true);
        else setActionError(localize('Deriv did not quote any trade. Read the errors below.'));
    };

    const stopBeforeSubmit = () => {
        if (phase !== 'reviewing' && phase !== 'executing') return;
        stop_ref.current = true;
        setStopping(true);
        setItems(previous => {
            const next: Record<string, TItemState> = { ...previous };
            Object.keys(next).forEach(id => {
                const item = next[id];
                if (item.status === 'quoted' || item.status === 'pending') {
                    next[id] = { ...item, status: 'cancelled', error: localize('Stopped before the trade was sent.') };
                }
            });
            return next;
        });
        if (phase === 'reviewing') setPhase('reviewed');
    };

    const execute = async () => {
        if (is_busy) return;
        const ready = trades.filter(trade => items[trade.id]?.status === 'quoted' && items[trade.id]?.proposal);
        if (!ready.length) return;

        setReviewOpen(false);
        setPhase('executing');
        setBusy(true);
        setActionError('');
        stop_ref.current = false;
        setStopping(false);

        const next_items: Record<string, TItemState> = { ...items };
        for (const trade of trades) {
            const item = next_items[trade.id];
            if (!item || item.status !== 'quoted' || !item.proposal) continue;

            if (stop_ref.current) {
                next_items[trade.id] = { ...item, status: 'cancelled', error: localize('Stopped before the trade was sent.') };
                setItems({ ...next_items });
                continue;
            }
            if (!guard.current.tryLock(`${trade.id}:${item.proposal.id}`)) {
                next_items[trade.id] = { ...item, status: 'failed', error: localize('This trade was already sent once.') };
                setItems({ ...next_items });
                continue;
            }

            next_items[trade.id] = { ...item, status: 'pending' };
            setItems({ ...next_items });

            const result = await buyProposal(item.proposal, {
                account: loginid,
                currency,
                source: 'bulk-trader',
                symbol: trade.symbol,
                contract_type: trade.contract_type,
            });
            if (result.ok) {
                next_items[trade.id] = { ...item, status: 'bought', purchase: result.purchase };
            } else {
                next_items[trade.id] = { ...item, status: 'failed', error: result.error };
                guard.current.release(`${trade.id}:${item.proposal.id}`);
            }
            setItems({ ...next_items });
        }

        setBusy(false);
        setPhase('done');
        setStopping(false);
    };

    const quoted_items = trades.map(trade => ({ trade, item: items[trade.id] })).filter(entry => entry.item?.proposal);
    const quoted_total = roundAmount(
        quoted_items.reduce((total, entry) => total + (entry.item?.proposal?.ask_price ?? 0), 0)
    );
    const quoted_payout = roundAmount(quoted_items.reduce((total, entry) => total + (entry.item?.proposal?.payout ?? 0), 0));
    const bought_count = Object.values(items).filter(item => item.status === 'bought').length;
    const failed_count = Object.values(items).filter(item => item.status === 'failed' || item.status === 'quote_failed').length;

    return (
        <div className='tt-page'>
            <AccountStrip
                loginid={loginid}
                balance={balance}
                currency={currency}
                connection_label={connection.label}
                connection_tone={connection.tone}
                is_logged_in={is_logged_in}
            >
                <div className='tt-account__fact'>
                    <span>{localize('Mode')}</span>
                    <strong>{mode === 'prepare' ? localize('Preparation only') : localize('Execution')}</strong>
                </div>
            </AccountStrip>

            {!is_connected && (
                <Alert tone='warn' title={localize('No Deriv connection')}>
                    {localize('You can prepare and review trades. Nothing can be quoted or bought without the connection.')}
                </Alert>
            )}

            <section className='tt-card' aria-label={localize('Bulk summary')}>
                <header className='tt-card__head'>
                    <h3>{localize('Bulk summary')}</h3>
                    <div className='tt-mode' role='group' aria-label={localize('Operating mode')}>
                        <button
                            type='button'
                            className={`tt-mode__button ${mode === 'prepare' ? 'is-active' : ''}`}
                            aria-pressed={mode === 'prepare'}
                            onClick={() => setMode('prepare')}
                            disabled={is_locked}
                        >
                            {localize('Preparation')}
                        </button>
                        <button
                            type='button'
                            className={`tt-mode__button ${mode === 'execute' ? 'is-active' : ''}`}
                            aria-pressed={mode === 'execute'}
                            onClick={() => setMode('execute')}
                            disabled={is_locked}
                        >
                            {localize('Execution')}
                        </button>
                    </div>
                </header>

                <dl className='tt-tiles'>
                    <div>
                        <dt>{localize('Trades configured')}</dt>
                        <dd>{summary.count}</dd>
                    </div>
                    <div>
                        <dt>{localize('Ready')}</dt>
                        <dd>{summary.ready_count}</dd>
                    </div>
                    <div>
                        <dt>{localize('Total intended stake')}</dt>
                        <dd>{formatMoney(summary.total_stake, currency)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Estimated maximum exposure')}</dt>
                        <dd>{formatMoney(summary.max_exposure, currency)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Account balance')}</dt>
                        <dd>{is_logged_in ? formatMoney(balance, currency) : '—'}</dd>
                    </div>
                    <div>
                        <dt>{localize('Balance after all stakes')}</dt>
                        <dd>{is_logged_in && summary.total_stake ? formatMoney(balance - summary.total_stake, currency) : '—'}</dd>
                    </div>
                </dl>

                <p className='tt-note'>
                    {localize(
                        'Every entry is a fixed-stake option trade, so the most that can be lost is the total stake. This is an estimate, not a Deriv quote.'
                    )}
                </p>

                {validation_errors.length > 0 && (
                    <Alert tone='error' title={localize('These details need a fix')}>
                        <ul className='tt-list'>
                            {validation_errors.map(error => (
                                <li key={error}>{error}</li>
                            ))}
                        </ul>
                    </Alert>
                )}
                {action_error && (
                    <Alert tone='error' title={localize('The batch stopped')}>
                        {action_error}
                    </Alert>
                )}
            </section>

            <section className='tt-card tt-batch' aria-label={localize('Batch configuration')}>
                <header className='tt-card__head'>
                    <h3>
                        {localize('Batch configuration')} ({trades.length}{' '}
                        {trades.length === 1 ? localize('trade') : localize('trades')})
                    </h3>
                    <StatusPill tone='muted'>{localize('One setup for every trade')}</StatusPill>
                </header>
                <p className='tt-note'>
                    {localize(
                        'Choose one market, one contract type, one prediction and one stake. Every trade in this batch uses this same configuration. Open "Customise each trade" only if you want to change a single trade.'
                    )}
                </p>
                {shared && (
                    <div className='tt-form tt-form--bulk'>
                        <Field label={localize('Market')} htmlFor='bulk-shared-market'>
                            <MarketSelect
                                id='bulk-shared-market'
                                markets={markets}
                                value={shared.symbol}
                                disabled={is_locked}
                                onChange={symbol => applyToAll({ symbol })}
                            />
                        </Field>
                        <Field label={localize('Contract type')} htmlFor='bulk-shared-contract'>
                            <ContractSelect
                                id='bulk-shared-contract'
                                value={shared.contract_type}
                                disabled={is_locked}
                                onChange={changeSharedContractType}
                            />
                        </Field>
                        <Field label={localize('Stake')} htmlFor='bulk-shared-stake'>
                            <StakeInput
                                id='bulk-shared-stake'
                                value={shared.stake}
                                currency={currency}
                                disabled={is_locked}
                                onChange={stake => applyToAll({ stake })}
                            />
                        </Field>
                        <Field label={localize('Duration')} htmlFor='bulk-shared-duration'>
                            <DurationInput
                                id='bulk-shared-duration'
                                contract_type={shared.contract_type}
                                duration={shared.duration}
                                unit={shared.duration_unit}
                                disabled={is_locked}
                                onDurationChange={duration => applyToAll({ duration })}
                                onUnitChange={duration_unit => applyToAll({ duration_unit })}
                            />
                        </Field>
                        {needsPrediction(shared.contract_type) ? (
                            <Field label={localize('Last digit')} htmlFor='bulk-shared-prediction'>
                                <PredictionInput
                                    id='bulk-shared-prediction'
                                    value={shared.prediction}
                                    disabled={is_locked}
                                    onChange={prediction => applyToAll({ prediction })}
                                />
                            </Field>
                        ) : (
                            <div className='tt-bulk__spacer' aria-hidden='true' />
                        )}
                    </div>
                )}
                <p className='tt-note'>
                    {localize('Total intended stake')}: {formatMoney(summary.total_stake, currency)} ·{' '}
                    {localize('Trades')}: {trades.length}
                </p>
            </section>

            <section className='tt-card' aria-label={localize('Trade configurations')}>
                <header className='tt-card__head'>
                    <h3>
                        {localize('Trade configurations')} ({trades.length}/{MAX_BULK_TRADES})
                    </h3>
                    <div className='tt-actions tt-actions--inline'>
                        <label className='tt-count' htmlFor='bulk-trade-count'>
                            <span>{localize('Number of trades')}</span>
                            <input
                                id='bulk-trade-count'
                                className='tt-input tt-count__input'
                                type='number'
                                min={1}
                                max={MAX_BULK_TRADES}
                                step={1}
                                value={trades.length}
                                disabled={is_locked}
                                onChange={event => changeTradeCount(event.target.value)}
                            />
                        </label>
                        {trades.length > 1 && (
                            <button
                                type='button'
                                className='tt-button'
                                aria-pressed={show_rows}
                                onClick={() => setShowRows(value => !value)}
                            >
                                {show_rows ? localize('Hide per-trade edits') : localize('Customise each trade')}
                            </button>
                        )}
                        <button type='button' className='tt-button' onClick={addTrade} disabled={is_locked || trades.length >= MAX_BULK_TRADES}>
                            {localize('Add trade')}
                        </button>
                    </div>
                </header>

                {!trades.length && (
                    <EmptyToolsState title={localize('No trade configurations')}>
                        {localize('Add a trade to start.')}
                    </EmptyToolsState>
                )}

                <div className='tt-bulk'>
                    {trades.map((trade, index) => {
                        const item = items[trade.id];
                        const errors = trade_errors[trade.id] ?? [];
                        const status = item?.status ?? 'draft';
                        const purchase = item?.purchase;
                        const status_update = purchase ? statuses[purchase.contract_id] : undefined;
                        const contract_label = getContractType(trade.contract_type)?.label ?? trade.contract_type;

                        return (
                            <article className='tt-bulk__row' key={trade.id}>
                                <div className='tt-bulk__head'>
                                    <span className='tt-bulk__index'>#{index + 1}</span>
                                    <span className='tt-bulk__title'>
                                        {trade.symbol || localize('No market')} · {contract_label}
                                    </span>
                                    <StatusPill tone={ITEM_TONES[status]}>{ITEM_LABELS[status]}</StatusPill>
                                </div>

                                {show_rows && (
                                <div className='tt-form tt-form--bulk'>
                                    <Field label={localize('Market')} htmlFor={`bulk-market-${trade.id}`}>
                                        <MarketSelect
                                            id={`bulk-market-${trade.id}`}
                                            markets={markets}
                                            value={trade.symbol}
                                            disabled={is_locked}
                                            onChange={symbol => editTrade(trade.id, { symbol })}
                                        />
                                    </Field>
                                    <Field label={localize('Contract type')} htmlFor={`bulk-contract-${trade.id}`}>
                                        <ContractSelect
                                            id={`bulk-contract-${trade.id}`}
                                            value={trade.contract_type}
                                            disabled={is_locked}
                                            onChange={value => changeContractType(trade.id, value)}
                                        />
                                    </Field>
                                    <Field label={localize('Stake')} htmlFor={`bulk-stake-${trade.id}`}>
                                        <StakeInput
                                            id={`bulk-stake-${trade.id}`}
                                            value={trade.stake}
                                            currency={currency}
                                            disabled={is_locked}
                                            onChange={stake => editTrade(trade.id, { stake })}
                                        />
                                    </Field>
                                    <Field label={localize('Duration')} htmlFor={`bulk-duration-${trade.id}`}>
                                        <DurationInput
                                            id={`bulk-duration-${trade.id}`}
                                            contract_type={trade.contract_type}
                                            duration={trade.duration}
                                            unit={trade.duration_unit}
                                            disabled={is_locked}
                                            onDurationChange={duration => editTrade(trade.id, { duration })}
                                            onUnitChange={duration_unit => editTrade(trade.id, { duration_unit })}
                                        />
                                    </Field>
                                    {needsPrediction(trade.contract_type) ? (
                                        <Field label={localize('Last digit')} htmlFor={`bulk-prediction-${trade.id}`}>
                                            <PredictionInput
                                                id={`bulk-prediction-${trade.id}`}
                                                value={trade.prediction}
                                                disabled={is_locked}
                                                onChange={prediction => editTrade(trade.id, { prediction })}
                                            />
                                        </Field>
                                    ) : (
                                        <div className='tt-bulk__spacer' aria-hidden='true' />
                                    )}
                                </div>

                                )}

                                <div className='tt-bulk__meta'>
                                    <span>
                                        {localize('Quote')}:{' '}
                                        {item?.proposal
                                            ? `${formatMoney(item.proposal.ask_price, currency)} → ${formatMoney(item.proposal.payout, currency)}`
                                            : '—'}
                                    </span>
                                    <span>
                                        {localize('Duration')}: {trade.duration} {durationUnitLabel(trade.duration_unit).toLowerCase()}
                                    </span>
                                    {purchase && (
                                        <span>
                                            {localize('Contract')}: {purchase.contract_id} ·{' '}
                                            {status_update ? contractStatusLabel(status_update) : localize('Waiting for Deriv')}
                                            {status_update ? ` · ${formatMoney(status_update.profit, currency)}` : ''}
                                        </span>
                                    )}
                                </div>

                                {item?.error && <p className='tt-bulk__error'>{item.error}</p>}
                                {errors.length > 0 && (
                                    <ul className='tt-list tt-list--error'>
                                        {errors.map(error => (
                                            <li key={error}>{error}</li>
                                        ))}
                                    </ul>
                                )}

                                <div className='tt-bulk__actions'>
                                    <button
                                        type='button'
                                        className='tt-button tt-button--small'
                                        onClick={() => copyTrade(trade.id)}
                                        disabled={is_locked || trades.length >= MAX_BULK_TRADES}
                                    >
                                        {localize('Duplicate')}
                                    </button>
                                    <button
                                        type='button'
                                        className='tt-button tt-button--small tt-button--danger'
                                        onClick={() => dropTrade(trade.id)}
                                        disabled={is_locked || trades.length <= 1}
                                    >
                                        {localize('Remove')}
                                    </button>
                                </div>
                            </article>
                        );
                    })}
                </div>
            </section>

            <section className='tt-card' aria-label={localize('Run controls')}>
                <header className='tt-card__head'>
                    <h3>{mode === 'prepare' ? localize('Preparation mode') : localize('Execution mode')}</h3>
                    <StatusPill tone={is_busy ? 'pending' : phase === 'done' ? 'success' : 'muted'}>
                        {is_busy
                            ? localize('Working...')
                            : phase === 'done'
                              ? localize('Finished')
                              : phase === 'reviewed'
                                ? localize('Ready for confirmation')
                                : localize('Not started')}
                    </StatusPill>
                </header>

                {mode === 'prepare' ? (
                    <>
                        <p className='tt-note'>
                            {localize(
                                'Preparation mode checks the details and the balance. It never sends a trade to Deriv.'
                            )}
                        </p>
                        <div className='tt-actions'>
                            <button type='button' className='tt-button tt-button--primary' onClick={validateOnly} disabled={is_locked}>
                                {localize('Validate configuration')}
                            </button>
                        </div>
                    </>
                ) : (
                    <>
                        <p className='tt-note'>
                            {localize(
                                'Execution mode asks Deriv for a quote on every trade. Nothing is bought until you confirm the full list.'
                            )}
                        </p>
                        <div className='tt-actions'>
                            <button
                                type='button'
                                className='tt-button tt-button--primary'
                                onClick={reviewAndQuote}
                                disabled={is_busy || (phase !== 'prepare' && phase !== 'reviewed' && phase !== 'done')}
                            >
                                {is_busy && phase === 'reviewing'
                                    ? localize('Getting quotes...')
                                    : quoted_items.length
                                      ? localize('Get fresh quotes')
                                      : localize('Review and quote all trades')}
                            </button>
                            {(phase === 'reviewing' || phase === 'executing') && (
                                <button type='button' className='tt-button tt-button--danger' onClick={stopBeforeSubmit} disabled={is_stopping}>
                                    {is_stopping ? localize('Stopping...') : localize('Stop before the next trade')}
                                </button>
                            )}
                        </div>
                        <p className='tt-note'>
                            {localize(
                                'Stop cancels trades that are not sent yet. A contract that Deriv already bought cannot be cancelled here.'
                            )}
                        </p>
                        {(phase === 'done' || quoted_items.length > 0) && (
                            <div className='tt-run-summary'>
                                <span>{localize('Bought')}: {bought_count}</span>
                                <span>{localize('Failed')}: {failed_count}</span>
                                <span>{localize('Quoted total')}: {formatMoney(quoted_total, currency)}</span>
                                <span>{localize('Quoted payout total')}: {formatMoney(quoted_payout, currency)}</span>
                            </div>
                        )}
                    </>
                )}
            </section>

            <ConfirmDialog
                is_open={review_open}
                title={localize('Confirm every trade in this batch')}
                confirm_label={localize('Confirm and send all')}
                is_busy={is_busy}
                on_cancel={() => setReviewOpen(false)}
                on_confirm={execute}
            >
                <div className='tt-review'>
                    {quoted_items.map((entry, index) => (
                        <div className='tt-review__row' key={entry.trade.id}>
                            <span className='tt-review__index'>#{index + 1}</span>
                            <span className='tt-review__name'>
                                {entry.trade.symbol} · {getContractType(entry.trade.contract_type)?.label}
                            </span>
                            <span>{entry.trade.duration} {durationUnitLabel(entry.trade.duration_unit).toLowerCase()}</span>
                            <span>{formatMoney(entry.item?.proposal?.ask_price, currency)}</span>
                            <span>{formatMoney(entry.item?.proposal?.payout, currency)}</span>
                        </div>
                    ))}
                    {quoted_items.length !== trades.length && (
                        <p className='tt-note'>
                            {trades.length - quoted_items.length}{' '}
                            {localize('trade has no quote and will not be sent. Check its error first.')}
                        </p>
                    )}
                </div>

                <dl className='tt-facts tt-facts--compact'>
                    <div>
                        <dt>{localize('Trades to send')}</dt>
                        <dd>{quoted_items.length}</dd>
                    </div>
                    <div>
                        <dt>{localize('Total intended stake')}</dt>
                        <dd>{formatMoney(summary.total_stake, currency)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Total ask price')}</dt>
                        <dd>{formatMoney(quoted_total, currency)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Total payout')}</dt>
                        <dd>{formatMoney(quoted_payout, currency)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Balance after the batch')}</dt>
                        <dd>{formatMoney(balance - quoted_total, currency)}</dd>
                    </div>
                </dl>
                <p className='tt-note'>
                    {localize(
                        'These are real Deriv quotes. The price can change before each purchase. Each trade is sent once, one after another.'
                    )}
                </p>
            </ConfirmDialog>
        </div>
    );
};

export default BulkTrader;
