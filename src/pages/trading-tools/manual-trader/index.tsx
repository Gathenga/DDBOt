import React from 'react';
import { DISPLAY_CURRENCY_FLAGS, useDisplayMoney } from '@/utils/display-currency';
import { localize } from '@deriv-com/translations';
import MarketSelect from '../components/market-select';
import {
    AccountStrip,
    Alert,
    ConfirmDialog,
    ContractSelect,
    DurationInput,
    Field,
    PredictionInput,
    StakeInput,
    StatusPill,
} from '../components/trade-controls';
import { buyProposal, requestProposal, TProposal,TPurchase } from '../trading-api';
import {
    durationUnitLabel,
    getContractType,
    getDurationUnits,
    needsPrediction,
    PurchaseGuard,
    roundAmount,
    TInstrument,
    validateInstrument,
} from '../trading-tools-utils';
import { useContractStatuses } from '../use-contract-status';
import { useTradingSession } from '../use-trading-session';

const ManualTrader = () => {
    const session = useTradingSession();
    const { markets, is_connected, is_logged_in, balance, currency, loginid, connection } = session;
    const native_currency = String(currency || 'USD').toUpperCase();
    const money = useDisplayMoney();
    const display_currency = money.display_currency;
    const same_currency = display_currency === native_currency;

    const [form, setForm] = React.useState<TInstrument>({
        symbol: '',
        contract_type: 'CALL',
        stake: '10',
        duration: '5',
        duration_unit: 't',
        prediction: '5',
    });
    const [proposal, setProposal] = React.useState<TProposal | null>(null);
    const [proposal_error, setProposalError] = React.useState('');
    const [form_errors, setFormErrors] = React.useState<string[]>([]);
    const [is_requesting, setRequesting] = React.useState(false);
    const [is_buying, setBuying] = React.useState(false);
    const [confirm_open, setConfirmOpen] = React.useState(false);
    const [purchase, setPurchase] = React.useState<TPurchase | null>(null);
    const [purchase_error, setPurchaseError] = React.useState('');
    const guard = React.useRef(new PurchaseGuard());

    const statuses = useContractStatuses(purchase ? [purchase.contract_id] : []);
    const contract_status = purchase ? statuses[purchase.contract_id] : undefined;

    // Use a real market when the user has not picked one yet.
    React.useEffect(() => {
        if (form.symbol || !markets.length) return;
        const preferred = markets.find(item => item.is_open) ?? markets[0];
        setForm(previous => ({ ...previous, symbol: preferred.symbol }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [markets]);

    const updateForm = (patch: Partial<TInstrument>) => {
        setForm(previous => ({ ...previous, ...patch }));
        // A quote belongs to the exact details that made it.
        setProposal(null);
        setProposalError('');
        setFormErrors([]);
        setPurchaseError('');
    };

    const changeContractType = (contract_type: string) => {
        const units = getDurationUnits(contract_type);
        updateForm({
            contract_type,
            duration_unit: units.includes(form.duration_unit) ? form.duration_unit : units[0],
        });
    };

    const stake_number = Number(form.stake);
    const native_stake =
        Number.isFinite(stake_number) && stake_number > 0 ? money.convertToNative(stake_number, native_currency) : null;
    const native_form: TInstrument = {
        ...form,
        stake: native_stake !== null ? String(native_stake) : '0',
    };
    const options = { is_connected, is_logged_in, balance, currency: native_currency };
    const rate_errors =
        native_stake === null && stake_number > 0
            ? ['The exchange rate is not available. Wait for a live rate before quoting.']
            : [];
    const param_errors = [
        ...rate_errors,
        ...validateInstrument(native_form, { ...options, is_connected: true, is_logged_in: true }),
    ];
    const can_quote = is_connected && markets.length > 0 && param_errors.length === 0;

    const getQuote = async () => {
        const errors = [...rate_errors, ...validateInstrument(native_form, options)];
        if (errors.length) {
            setFormErrors(errors);
            return;
        }
        setFormErrors([]);
        setProposalError('');
        setRequesting(true);
        // Deriv receives the real account-currency stake, never the display value.
        const result = await requestProposal(native_form, native_currency);
        setRequesting(false);
        if (result.ok) setProposal(result.proposal);
        else setProposalError(result.error);
    };

    const buy = async () => {
        if (!proposal) return;
        // The quote id makes a second click on the same quote do nothing,
        // while a fresh quote can still be bought.
        if (!guard.current.tryLock(proposal.id)) return;
        setBuying(true);
        setPurchaseError('');
        const result = await buyProposal(proposal, {
            account: loginid,
            currency: native_currency,
            source: 'manual-trader',
            symbol: form.symbol,
            contract_type: form.contract_type,
        });
        setBuying(false);
        setConfirmOpen(false);
        if (result.ok) {
            setPurchase(result.purchase);
            setProposal(null);
        } else {
            setPurchaseError(result.error);
            // A rejected purchase may be retried with a new quote.
            guard.current.release(proposal.id);
        }
    };

    const profit = proposal ? roundAmount(proposal.payout - proposal.ask_price) : null;
    const contract_label = getContractType(form.contract_type)?.label ?? form.contract_type;
    const MoneyLine = ({ amount, className }: { amount: number | null | undefined; className?: string }) => {
        if (amount === null || amount === undefined || !Number.isFinite(amount)) return <>—</>;
        if (same_currency) return <span className={className}>{money.formatNative(amount, native_currency)}</span>;
        const converted = money.convert(amount, native_currency);
        if (converted === null) {
            return (
                <span className={className}>
                    Rate unavailable <small className='tt-native'>{money.formatNative(amount, native_currency)}</small>
                </span>
            );
        }
        return (
            <span className={className}>
                {money.formatDisplay(converted)}{' '}
                <small className='tt-native'>{money.formatNative(amount, native_currency)}</small>
            </span>
        );
    };

    return (
        <div className='tt-page'>
            <AccountStrip
                loginid={loginid}
                balance={balance}
                currency={native_currency}
                connection_label={connection.label}
                connection_tone={connection.tone}
                is_logged_in={is_logged_in}
            />
            {!same_currency && (
                <div className='tt-currency-note'>
                    Stake and results are shown in {DISPLAY_CURRENCY_FLAGS[display_currency]} {display_currency}. Deriv
                    trades in {native_currency}.{money.rates_are_cached && ' A cached exchange rate is in use.'}
                    {money.error && ' The live exchange rate is unavailable.'}
                </div>
            )}

            {!is_connected && (
                <Alert tone='warn' title={localize('No Deriv connection')}>
                    {localize('You can prepare trade details. A quote or a purchase needs the connection and a login.')}
                </Alert>
            )}

            <div className='tt-grid tt-grid--manual'>
                <section className='tt-card' aria-label={localize('Trade setup')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Trade setup')}</h3>
                        <StatusPill tone='muted'>{localize('One contract')}</StatusPill>
                    </header>

                    <div className='tt-form'>
                        <Field label={localize('Market')} htmlFor='manual-market'>
                            <MarketSelect
                                id='manual-market'
                                markets={markets}
                                value={form.symbol}
                                onChange={symbol => updateForm({ symbol })}
                            />
                        </Field>

                        <Field label={localize('Contract type')} htmlFor='manual-contract'>
                            <ContractSelect
                                id='manual-contract'
                                value={form.contract_type}
                                onChange={changeContractType}
                            />
                        </Field>

                        <Field
                            label={`${localize('Stake')} (${display_currency}) ${DISPLAY_CURRENCY_FLAGS[display_currency]}`}
                            htmlFor='manual-stake'
                            hint={
                                native_stake === null
                                    ? 'The exchange rate is not available yet. Wait for the live rate before quoting.'
                                    : same_currency
                                      ? 'This is your own stake. The app never raises it.'
                                      : `Deriv receives ${native_stake.toFixed(2)} ${native_currency}. This is your own stake; the app never raises it.`
                            }
                        >
                            <StakeInput
                                id='manual-stake'
                                value={form.stake}
                                currency={display_currency}
                                onChange={stake => updateForm({ stake })}
                            />
                        </Field>

                        <Field label={localize('Duration')} htmlFor='manual-duration'>
                            <DurationInput
                                id='manual-duration'
                                contract_type={form.contract_type}
                                duration={form.duration}
                                unit={form.duration_unit}
                                onDurationChange={duration => updateForm({ duration })}
                                onUnitChange={duration_unit => updateForm({ duration_unit })}
                            />
                        </Field>

                        {needsPrediction(form.contract_type) && (
                            <Field label={localize('Last digit prediction')} htmlFor='manual-prediction'>
                                <PredictionInput
                                    id='manual-prediction'
                                    value={form.prediction}
                                    onChange={prediction => updateForm({ prediction })}
                                />
                            </Field>
                        )}
                    </div>

                    {form_errors.length > 0 && (
                        <Alert tone='error' title={localize('Check the trade details')}>
                            <ul className='tt-list'>
                                {form_errors.map(error => (
                                    <li key={error}>{error}</li>
                                ))}
                            </ul>
                        </Alert>
                    )}

                    <div className='tt-actions'>
                        <button
                            type='button'
                            className='tt-button tt-button--primary'
                            onClick={getQuote}
                            disabled={!can_quote || is_requesting}
                        >
                            {is_requesting
                                ? localize('Getting the quote...')
                                : proposal
                                  ? localize('Refresh the quote')
                                  : localize('Get a live quote')}
                        </button>
                        <button
                            type='button'
                            className='tt-button tt-button--buy'
                            onClick={() => setConfirmOpen(true)}
                            disabled={!proposal || is_buying}
                        >
                            {localize('Buy this contract')}
                        </button>
                    </div>
                    <p className='tt-note'>
                        {localize(
                            'A quote does not buy anything. Any change to the trade details removes the quote, so a purchase always uses a fresh one.'
                        )}
                    </p>
                </section>

                <section className='tt-card' aria-label={localize('Deriv quote')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Deriv quote')}</h3>
                        <StatusPill tone={proposal ? 'success' : 'muted'}>
                            {proposal ? localize('Live from Deriv') : localize('No quote yet')}
                        </StatusPill>
                    </header>

                    {proposal_error && (
                        <Alert tone='error' title={localize('The quote failed')}>
                            {proposal_error}
                        </Alert>
                    )}

                    {!proposal && !proposal_error && (
                        <p className='tt-empty-text'>
                            {localize('Get a quote to see the real ask price and the real payout from Deriv.')}
                        </p>
                    )}

                    {proposal && (
                        <>
                            <dl className='tt-facts'>
                                <div>
                                    <dt>{localize('Ask price')}</dt>
                                    <dd>
                                        <MoneyLine amount={proposal.ask_price} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Payout')}</dt>
                                    <dd>
                                        <MoneyLine amount={proposal.payout} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Potential profit')}</dt>
                                    <dd className={profit && profit > 0 ? 'is-up' : 'is-down'}>
                                        <MoneyLine amount={profit} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Potential loss')}</dt>
                                    <dd className='is-down'>
                                        <MoneyLine amount={-proposal.ask_price} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Spot')}</dt>
                                    <dd>{proposal.spot ?? '—'}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Duration')}</dt>
                                    <dd>
                                        {form.duration} {durationUnitLabel(form.duration_unit).toLowerCase()}
                                    </dd>
                                </div>
                            </dl>
                            {proposal.longcode && <p className='tt-longcode'>{proposal.longcode}</p>}
                            <p className='tt-note'>
                                {localize('The ask price comes from Deriv. It can change before you buy.')}
                            </p>
                        </>
                    )}
                </section>

                <section className='tt-card' aria-label={localize('Contract result')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Contract result')}</h3>
                        {purchase && (
                            <StatusPill tone='pending'>
                                {localize('Contract')} {purchase.contract_id}
                            </StatusPill>
                        )}
                    </header>

                    {purchase_error && (
                        <Alert tone='error' title={localize('The purchase failed')}>
                            {purchase_error}
                        </Alert>
                    )}

                    {!purchase && !purchase_error && (
                        <p className='tt-empty-text'>
                            {localize('A bought contract appears here with its real status from Deriv.')}
                        </p>
                    )}

                    {purchase && (
                        <>
                            <dl className='tt-facts'>
                                <div>
                                    <dt>{localize('Status')}</dt>
                                    <dd>{contract_status ? contract_status.status : localize('Waiting for Deriv')}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Bought for')}</dt>
                                    <dd>
                                        <MoneyLine amount={purchase.buy_price} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Payout')}</dt>
                                    <dd>
                                        <MoneyLine amount={purchase.payout} />
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Profit or loss')}</dt>
                                    <dd
                                        className={contract_status && contract_status.profit >= 0 ? 'is-up' : 'is-down'}
                                    >
                                        {contract_status ? <MoneyLine amount={contract_status.profit} /> : '—'}
                                    </dd>
                                </div>
                                <div>
                                    <dt>{localize('Entry spot')}</dt>
                                    <dd>{contract_status?.entry_spot ?? '—'}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Current or exit spot')}</dt>
                                    <dd>{contract_status?.exit_tick ?? contract_status?.current_spot ?? '—'}</dd>
                                </div>
                            </dl>
                            {purchase.longcode && <p className='tt-longcode'>{purchase.longcode}</p>}
                            <p className='tt-note'>
                                {localize(
                                    'This card shows updates that arrive from Deriv for this contract. A sale or a cancellation is not offered on this page.'
                                )}
                            </p>
                        </>
                    )}
                </section>
            </div>

            <ConfirmDialog
                is_open={confirm_open}
                title={localize('Confirm this purchase')}
                confirm_label={localize('Confirm and buy')}
                is_busy={is_buying}
                on_cancel={() => setConfirmOpen(false)}
                on_confirm={buy}
            >
                {proposal && (
                    <dl className='tt-facts tt-facts--compact'>
                        <div>
                            <dt>{localize('Market')}</dt>
                            <dd>{markets.find(item => item.symbol === form.symbol)?.name ?? form.symbol}</dd>
                        </div>
                        <div>
                            <dt>{localize('Contract')}</dt>
                            <dd>{contract_label}</dd>
                        </div>
                        <div>
                            <dt>{localize('Stake')}</dt>
                            <dd>
                                <MoneyLine amount={proposal.ask_price} />
                            </dd>
                        </div>
                        <div>
                            <dt>{localize('Payout')}</dt>
                            <dd>
                                <MoneyLine amount={proposal.payout} />
                            </dd>
                        </div>
                        <div>
                            <dt>{localize('Duration')}</dt>
                            <dd>
                                {form.duration} {durationUnitLabel(form.duration_unit).toLowerCase()}
                            </dd>
                        </div>
                        <div>
                            <dt>{localize('Potential loss')}</dt>
                            <dd className='is-down'>
                                <MoneyLine amount={-proposal.ask_price} />
                            </dd>
                        </div>
                    </dl>
                )}
                <p className='tt-note'>
                    {localize('This sends one real purchase to Deriv with your own money. Nothing else is bought.')}
                </p>
            </ConfirmDialog>
        </div>
    );
};

export default ManualTrader;
