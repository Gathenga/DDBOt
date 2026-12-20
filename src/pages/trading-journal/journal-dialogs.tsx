import React from 'react';
import { localize } from '@deriv-com/translations';
import { useDisplayMoney } from '@/utils/display-currency';
import { Alert, ConfirmDialog, Field, StatusPill } from '@/pages/trading-tools/components/trade-controls';
import {
    BALANCE_SOURCE_LABELS,
    formatDateTime,
    formatDuration,
    OUTCOME_LABELS,
    SOURCE_LABELS,
    TBalanceSource,
    TJournalSession,
    TJournalTrade,
    TSessionSummary,
    TTradeOutcome,
} from './journal-utils';
import { TManualEntryInput } from './journal-store';

const toLocalInput = (timestamp: number | null): string => {
    if (!timestamp) return '';
    const date = new Date(timestamp);
    const offset = date.getTimezoneOffset() * 60000;
    return new Date(timestamp - offset).toISOString().slice(0, 16);
};

const balanceOptions = (deriv_available: boolean) => {
    const options: Array<{ value: TBalanceSource; label: string }> = [];
    if (deriv_available) options.push({ value: 'deriv', label: localize('Use the balance from Deriv') });
    options.push({ value: 'manual', label: localize('Enter the balance myself') });
    options.push({ value: 'unavailable', label: localize('I do not know the balance') });
    return options;
};

type TSessionStartDialog = {
    is_open: boolean;
    account: string;
    currency: string;
    deriv_balance: number | null;
    error: string;
    is_busy: boolean;
    on_cancel: () => void;
    on_confirm: (input: { starting_balance: number | null; starting_balance_source: TBalanceSource }) => void;
};

export const SessionStartDialog = ({
    is_open,
    account,
    currency,
    deriv_balance,
    error,
    is_busy,
    on_cancel,
    on_confirm,
}: TSessionStartDialog) => {
    const display_money = useDisplayMoney();
    const formatMoney = (value: number | null | undefined, code = 'USD') =>
        value === null || value === undefined ? '—' : display_money.formatInDisplay(value, code);
    const deriv_available = deriv_balance !== null && deriv_balance > 0;
    const [source, setSource] = React.useState<TBalanceSource>(deriv_available ? 'deriv' : 'manual');
    const [manual, setManual] = React.useState('');
    const [form_error, setFormError] = React.useState('');

    React.useEffect(() => {
        if (!is_open) return;
        setSource(deriv_available ? 'deriv' : 'manual');
        setManual('');
        setFormError('');
    }, [is_open, deriv_available]);

    const confirm = () => {
        if (source === 'deriv') {
            if (!deriv_available) {
                setFormError(localize('Deriv did not send a balance. Choose another option.'));
                return;
            }
            on_confirm({ starting_balance: deriv_balance, starting_balance_source: 'deriv' });
            return;
        }
        if (source === 'unavailable') {
            on_confirm({ starting_balance: null, starting_balance_source: 'unavailable' });
            return;
        }
        const value = Number(manual);
        if (!manual.trim() || !Number.isFinite(value) || value < 0) {
            setFormError(localize('Enter a starting balance of zero or more.'));
            return;
        }
        setFormError('');
        on_confirm({ starting_balance: value, starting_balance_source: 'manual' });
    };

    return (
        <ConfirmDialog
            is_open={is_open}
            title={localize('Start a trading session')}
            confirm_label={localize('Start session')}
            is_busy={is_busy}
            on_cancel={on_cancel}
            on_confirm={confirm}
        >
            <p className='tj-note'>
                {localize('Account')}: <strong>{account || localize('Guest')}</strong> · {currency}
            </p>
            <p className='tj-note'>
                {localize('A session records the balance and the trades of this account. It never starts a bot or buys a trade.')}
            </p>

            <Field label={localize('Starting balance')} htmlFor='tj-session-balance'>
                <div className='tj-choice'>
                    {balanceOptions(deriv_available).map(option => (
                        <label
                            key={option.value}
                            className={`tj-choice__option ${source === option.value ? 'is-active' : ''}`}
                        >
                            <input
                                type='radio'
                                name='tj-start-balance'
                                value={option.value}
                                checked={source === option.value}
                                onChange={() => setSource(option.value)}
                            />
                            <span>{option.label}</span>
                        </label>
                    ))}
                </div>
            </Field>

            {source === 'deriv' && deriv_available && (
                <p className='tj-fact-line'>
                    {localize('Deriv balance')}: <strong>{formatMoney(deriv_balance, currency)}</strong>{' '}
                    <StatusPill tone='success'>{localize('From Deriv')}</StatusPill>
                </p>
            )}

            {source === 'manual' && (
                <Field label={localize('Balance you entered')} htmlFor='tj-session-balance'>
                    <input
                        id='tj-session-balance'
                        className='tj-input'
                        type='number'
                        min={0}
                        step='0.01'
                        value={manual}
                        onChange={event => setManual(event.target.value)}
                        autoFocus
                    />
                </Field>
            )}

            {(form_error || error) && (
                <Alert tone='error' title={localize('The session was not saved')}>
                    {form_error || error}
                </Alert>
            )}
        </ConfirmDialog>
    );
};

type TSessionEndDialog = {
    is_open: boolean;
    session: TJournalSession | null;
    deriv_balance: number | null;
    summary: TSessionSummary | null;
    error: string;
    is_busy: boolean;
    on_cancel: () => void;
    on_confirm: (input: { ending_balance: number | null; ending_balance_source: TBalanceSource }) => void;
};

export const SessionEndDialog = ({
    is_open,
    session,
    deriv_balance,
    summary,
    error,
    is_busy,
    on_cancel,
    on_confirm,
}: TSessionEndDialog) => {
    const display_money = useDisplayMoney();
    const formatMoney = (value: number | null | undefined, code = 'USD') =>
        value === null || value === undefined ? '—' : display_money.formatInDisplay(value, code);
    const deriv_available = deriv_balance !== null && deriv_balance > 0;
    const [source, setSource] = React.useState<TBalanceSource>(deriv_available ? 'deriv' : 'manual');
    const [manual, setManual] = React.useState('');
    const [form_error, setFormError] = React.useState('');

    React.useEffect(() => {
        if (!is_open) return;
        setSource(deriv_available ? 'deriv' : 'manual');
        setManual('');
        setFormError('');
    }, [is_open, deriv_available]);

    const confirm = () => {
        if (source === 'deriv') {
            if (!deriv_available) {
                setFormError(localize('Deriv has not sent a balance. Choose another option.'));
                return;
            }
            on_confirm({ ending_balance: deriv_balance, ending_balance_source: 'deriv' });
            return;
        }
        if (source === 'unavailable') {
            on_confirm({ ending_balance: null, ending_balance_source: 'unavailable' });
            return;
        }
        const value = Number(manual);
        if (!manual.trim() || !Number.isFinite(value) || value < 0) {
            setFormError(localize('Enter a closing balance of zero or more.'));
            return;
        }
        setFormError('');
        on_confirm({ ending_balance: value, ending_balance_source: 'manual' });
    };

    return (
        <ConfirmDialog
            is_open={is_open}
            title={localize('End this trading session')}
            confirm_label={localize('End session')}
            is_busy={is_busy}
            on_cancel={on_cancel}
            on_confirm={confirm}
        >
            {session && summary && (
                <dl className='tj-facts tj-facts--compact'>
                    <div>
                        <dt>{localize('Started')}</dt>
                        <dd>{formatDateTime(session.started_at)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Duration')}</dt>
                        <dd>{formatDuration(summary.duration_ms)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Starting balance')}</dt>
                        <dd>
                            {session.starting_balance === null
                                ? localize('Unavailable')
                                : formatMoney(session.starting_balance, session.currency)}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Realised profit or loss')}</dt>
                        <dd className={summary.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                            {formatMoney(summary.realised_pl, session.currency)}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Completed trades')}</dt>
                        <dd>{summary.completed}</dd>
                    </div>
                    <div>
                        <dt>{localize('Wins / losses')}</dt>
                        <dd>
                            {summary.wins} / {summary.losses}
                        </dd>
                    </div>
                </dl>
            )}

            <Field label={localize('Closing balance')} htmlFor='tj-session-close'>
                <div className='tj-choice'>
                    {balanceOptions(deriv_available).map(option => (
                        <label
                            key={option.value}
                            className={`tj-choice__option ${source === option.value ? 'is-active' : ''}`}
                        >
                            <input
                                type='radio'
                                name='tj-end-balance'
                                value={option.value}
                                checked={source === option.value}
                                onChange={() => setSource(option.value)}
                            />
                            <span>{option.label}</span>
                        </label>
                    ))}
                </div>
            </Field>

            {source === 'deriv' && deriv_available && (
                <p className='tj-fact-line'>
                    {localize('Deriv balance')}: <strong>{formatMoney(deriv_balance, session?.currency ?? 'USD')}</strong>{' '}
                    <StatusPill tone='success'>{localize('From Deriv')}</StatusPill>
                </p>
            )}

            {source === 'manual' && (
                <Field label={localize('Closing balance you entered')} htmlFor='tj-session-close'>
                    <input
                        id='tj-session-close'
                        className='tj-input'
                        type='number'
                        min={0}
                        step='0.01'
                        value={manual}
                        onChange={event => setManual(event.target.value)}
                        autoFocus
                    />
                </Field>
            )}

            <p className='tj-note'>
                {localize('A completed session stays in the history and cannot be reopened.')}
            </p>

            {(form_error || error) && (
                <Alert tone='error' title={localize('The session was not ended')}>
                    {form_error || error}
                </Alert>
            )}
        </ConfirmDialog>
    );
};

export const emptyManualEntry = (): TManualEntryInput => ({
    symbol: '',
    contract_type: '',
    buy_price: '',
    payout: '',
    profit: '',
    entry_at: toLocalInput(Date.now()),
    exit_at: '',
    outcome: 'won',
    notes: '',
    tags: '',
});

export const manualEntryFromTrade = (trade: TJournalTrade): TManualEntryInput => ({
    symbol: trade.symbol,
    contract_type: trade.contract_type,
    buy_price: trade.buy_price === null ? '' : String(trade.buy_price),
    payout: trade.payout === null ? '' : String(trade.payout),
    profit: trade.profit === null ? '' : String(trade.profit),
    entry_at: toLocalInput(trade.entry_at),
    exit_at: toLocalInput(trade.exit_at),
    outcome: trade.outcome,
    notes: trade.notes,
    tags: trade.tags.join(', '),
});

type TManualEntryDialog = {
    is_open: boolean;
    mode: 'add' | 'edit';
    initial: TManualEntryInput;
    currency: string;
    error: string;
    is_busy: boolean;
    on_cancel: () => void;
    on_confirm: (input: TManualEntryInput) => void;
};

export const ManualEntryDialog = ({
    is_open,
    mode,
    initial,
    currency,
    error,
    is_busy,
    on_cancel,
    on_confirm,
}: TManualEntryDialog) => {
    const [form, setForm] = React.useState<TManualEntryInput>(initial);

    React.useEffect(() => {
        if (is_open) setForm(initial);
    }, [is_open, initial]);

    const set = (key: keyof TManualEntryInput, value: string) => setForm(previous => ({ ...previous, [key]: value }));

    return (
        <ConfirmDialog
            is_open={is_open}
            title={mode === 'add' ? localize('Add a manual journal entry') : localize('Edit the manual entry')}
            confirm_label={mode === 'add' ? localize('Add entry') : localize('Save changes')}
            is_busy={is_busy}
            on_cancel={on_cancel}
            on_confirm={() => on_confirm(form)}
        >
            <Alert tone='info' title={localize('Manual Entry')}>
                {localize('This is your own record. It is not a verified Deriv trade and it is not used for trading.')}
            </Alert>

            <div className='tj-form tj-form--two'>
                <Field label={localize('Market or symbol')} htmlFor='tj-manual-symbol'>
                    <input
                        id='tj-manual-symbol'
                        className='tj-input'
                        value={form.symbol}
                        onChange={event => set('symbol', event.target.value)}
                        placeholder='Volatility 100 (1s) Index'
                    />
                </Field>
                <Field label={localize('Contract type')} htmlFor='tj-manual-contract'>
                    <input
                        id='tj-manual-contract'
                        className='tj-input'
                        value={form.contract_type}
                        onChange={event => set('contract_type', event.target.value)}
                        placeholder='Rise/Fall'
                    />
                </Field>
                <Field label={`${localize('Buy price')} (${currency})`} htmlFor='tj-manual-buy'>
                    <input
                        id='tj-manual-buy'
                        className='tj-input'
                        type='number'
                        min={0}
                        step='0.01'
                        value={form.buy_price}
                        onChange={event => set('buy_price', event.target.value)}
                    />
                </Field>
                <Field label={`${localize('Payout')} (${currency})`} htmlFor='tj-manual-payout'>
                    <input
                        id='tj-manual-payout'
                        className='tj-input'
                        type='number'
                        min={0}
                        step='0.01'
                        value={form.payout}
                        onChange={event => set('payout', event.target.value)}
                    />
                </Field>
                <Field label={localize('Outcome')} htmlFor='tj-manual-outcome'>
                    <select
                        id='tj-manual-outcome'
                        className='tj-input tj-select'
                        value={form.outcome}
                        onChange={event => set('outcome', event.target.value as TTradeOutcome)}
                    >
                        {(['won', 'lost', 'sold', 'open', 'unknown'] as TTradeOutcome[]).map(outcome => (
                            <option key={outcome} value={outcome}>
                                {OUTCOME_LABELS[outcome]}
                            </option>
                        ))}
                    </select>
                </Field>
                <Field label={`${localize('Profit or loss')} (${currency})`} htmlFor='tj-manual-profit'>
                    <input
                        id='tj-manual-profit'
                        className='tj-input'
                        type='number'
                        step='0.01'
                        value={form.profit}
                        onChange={event => set('profit', event.target.value)}
                    />
                </Field>
                <Field label={localize('Entry time')} htmlFor='tj-manual-entry'>
                    <input
                        id='tj-manual-entry'
                        className='tj-input'
                        type='datetime-local'
                        value={form.entry_at}
                        onChange={event => set('entry_at', event.target.value)}
                    />
                </Field>
                <Field label={localize('Exit time')} htmlFor='tj-manual-exit'>
                    <input
                        id='tj-manual-exit'
                        className='tj-input'
                        type='datetime-local'
                        value={form.exit_at}
                        onChange={event => set('exit_at', event.target.value)}
                    />
                </Field>
            </div>

            <Field label={localize('Notes')} htmlFor='tj-manual-notes'>
                <textarea
                    id='tj-manual-notes'
                    className='tj-input tj-textarea'
                    rows={3}
                    maxLength={1000}
                    value={form.notes}
                    onChange={event => set('notes', event.target.value)}
                />
            </Field>
            <Field label={localize('Tags')} htmlFor='tj-manual-tags' hint={localize('Separate tags with commas.')}>
                <input
                    id='tj-manual-tags'
                    className='tj-input'
                    value={form.tags}
                    onChange={event => set('tags', event.target.value)}
                />
            </Field>

            {error && (
                <Alert tone='error' title={localize('The entry was not saved')}>
                    {error}
                </Alert>
            )}
        </ConfirmDialog>
    );
};

type TNotesDialog = {
    is_open: boolean;
    trade: TJournalTrade | null;
    error: string;
    on_cancel: () => void;
    on_confirm: (notes: string, tags: string) => void;
};

export const NotesDialog = ({ is_open, trade, error, on_cancel, on_confirm }: TNotesDialog) => {
    const [notes, setNotes] = React.useState('');
    const [tags, setTags] = React.useState('');

    React.useEffect(() => {
        if (!is_open || !trade) return;
        setNotes(trade.notes);
        setTags(trade.tags.join(', '));
    }, [is_open, trade]);

    return (
        <ConfirmDialog
            is_open={is_open}
            title={localize('Notes for this trade')}
            confirm_label={localize('Save notes')}
            on_cancel={on_cancel}
            on_confirm={() => on_confirm(notes, tags)}
        >
            {trade && (
                <p className='tj-note'>
                    {trade.symbol || localize('Unknown market')} · {SOURCE_LABELS[trade.source]} ·{' '}
                    {trade.contract_id ? `${localize('Contract')} ${trade.contract_id}` : localize('No contract id')}
                </p>
            )}
            {trade?.verified && (
                <Alert tone='info' title={localize('Deriv result is locked')}>
                    {localize('Only notes and tags can change. The contract result stays as Deriv sent it.')}
                </Alert>
            )}
            <Field label={localize('Notes')} htmlFor='tj-notes'>
                <textarea
                    id='tj-notes'
                    className='tj-input tj-textarea'
                    rows={3}
                    maxLength={1000}
                    value={notes}
                    onChange={event => setNotes(event.target.value)}
                />
            </Field>
            <Field label={localize('Tags')} htmlFor='tj-tags' hint={localize('Separate tags with commas.')}>
                <input id='tj-tags' className='tj-input' value={tags} onChange={event => setTags(event.target.value)} />
            </Field>
            {error && (
                <Alert tone='error' title={localize('The notes were not saved')}>
                    {error}
                </Alert>
            )}
        </ConfirmDialog>
    );
};

type TSessionDetailDialog = {
    is_open: boolean;
    summary: TSessionSummary | null;
    trades: TJournalTrade[];
    on_cancel: () => void;
};

export const SessionDetailDialog = ({ is_open, summary, trades, on_cancel }: TSessionDetailDialog) => {
    const display_money = useDisplayMoney();
    const formatMoney = (value: number | null | undefined, code = 'USD') =>
        value === null || value === undefined ? '—' : display_money.formatInDisplay(value, code);
    return (
    <ConfirmDialog
        is_open={is_open}
        title={localize('Session details')}
        confirm_label={localize('Close')}
        cancel_label={localize('Close')}
        on_cancel={on_cancel}
        on_confirm={on_cancel}
    >
        {summary && (
            <>
                <dl className='tj-facts tj-facts--compact'>
                    <div>
                        <dt>{localize('Started')}</dt>
                        <dd>{formatDateTime(summary.session.started_at)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Ended')}</dt>
                        <dd>
                            {summary.session.ended_at
                                ? formatDateTime(summary.session.ended_at)
                                : localize('Still active')}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Duration')}</dt>
                        <dd>{formatDuration(summary.duration_ms)}</dd>
                    </div>
                    <div>
                        <dt>{localize('Starting balance')}</dt>
                        <dd>
                            {summary.session.starting_balance === null
                                ? localize('Unavailable')
                                : `${formatMoney(summary.session.starting_balance, summary.session.currency)} (${BALANCE_SOURCE_LABELS[summary.session.starting_balance_source]})`}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Closing balance')}</dt>
                        <dd>
                            {summary.session.ending_balance === null
                                ? localize('Unavailable')
                                : `${formatMoney(summary.session.ending_balance, summary.session.currency)} (${BALANCE_SOURCE_LABELS[summary.session.ending_balance_source]})`}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Realised profit or loss')}</dt>
                        <dd className={summary.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                            {formatMoney(summary.realised_pl, summary.session.currency)}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Trade counts')}</dt>
                        <dd>
                            {summary.completed} {localize('closed')} · {summary.wins} {localize('won')} ·{' '}
                            {summary.losses} {localize('lost')}
                        </dd>
                    </div>
                    <div>
                        <dt>{localize('Win rate')}</dt>
                        <dd>{summary.win_rate === null ? '—' : `${summary.win_rate}%`}</dd>
                    </div>
                    <div>
                        <dt>{localize('Growth or reduction')}</dt>
                        <dd className={(summary.growth ?? 0) >= 0 ? 'is-up' : 'is-down'}>
                            {summary.growth === null ? '—' : `${summary.growth}%`}
                        </dd>
                    </div>
                </dl>

                {trades.length === 0 ? (
                    <p className='tj-note'>{localize('This session has no journal trades.')}</p>
                ) : (
                    <div className='tj-session-trades'>
                        {trades.map(trade => (
                            <div className='tj-session-trades__row' key={trade.id}>
                                <span>{trade.symbol || localize('Unknown market')}</span>
                                <span>{SOURCE_LABELS[trade.source]}</span>
                                <span>{OUTCOME_LABELS[trade.outcome]}</span>
                                <span className={trade.profit !== null && trade.profit >= 0 ? 'is-up' : 'is-down'}>
                                    {trade.profit === null
                                        ? '—'
                                        : formatMoney(trade.profit, summary.session.currency)}
                                </span>
                            </div>
                        ))}
                    </div>
                )}
            </>
        )}
    </ConfirmDialog>
    );
};
