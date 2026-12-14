import React from 'react';
import { localize } from '@deriv-com/translations';
import { requestProposal, TProposal } from '../trading-api';
import { useTradingSession } from '../use-trading-session';
import {
    calculateRisk,
    durationUnitLabel,
    formatMoney,
    formatPercent,
    getContractType,
    RISK_PROFILES,
    TInstrument,
    TRiskProfileId,
    TStakeMode,
    TValidationOptions,
    validateInstrument,
} from '../trading-tools-utils';
import { AccountStrip, Alert, ContractSelect, DurationInput, Field, StatusPill } from '../components/trade-controls';
import MarketSelect from '../components/market-select';

const RiskCalculator = () => {
    const session = useTradingSession();
    const { markets, is_connected, is_logged_in, balance, currency, loginid, connection } = session;

    const [profile, setProfile] = React.useState<TRiskProfileId>('moderate');
    const [stake_mode, setStakeMode] = React.useState<TStakeMode>('percent');
    const [inputs, setInputs] = React.useState({
        balance: '',
        available_amount: '',
        risk_percentage: '2',
        desired_stake: '10',
        payout: '',
        take_profit: '',
        max_loss: '',
    });
    const [quote_instrument, setQuoteInstrument] = React.useState<TInstrument>({
        symbol: '',
        contract_type: 'CALL',
        stake: '10',
        duration: '5',
        duration_unit: 't',
        prediction: '5',
    });
    const [quote, setQuote] = React.useState<TProposal | null>(null);
    const [quote_error, setQuoteError] = React.useState('');
    const [is_requesting, setRequesting] = React.useState(false);
    const [did_prefill, setPrefill] = React.useState(false);

    // Fill the account facts once, from the real store.
    React.useEffect(() => {
        if (did_prefill || !is_logged_in) return;
        setInputs(previous => ({
            ...previous,
            balance: previous.balance || (balance > 0 ? String(balance) : ''),
            available_amount: previous.available_amount || (balance > 0 ? String(balance) : ''),
        }));
        setPrefill(true);
    }, [balance, is_logged_in, did_prefill]);

    React.useEffect(() => {
        if (quote_instrument.symbol || !markets.length) return;
        const preferred = markets.find(item => item.is_open) ?? markets[0];
        setQuoteInstrument(previous => ({ ...previous, symbol: preferred.symbol }));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [markets]);

    const setInput = (key: keyof typeof inputs, value: string) => {
        setInputs(previous => ({ ...previous, [key]: value }));
        setQuote(null);
    };

    const chooseProfile = (id: TRiskProfileId) => {
        setProfile(id);
        const preset = RISK_PROFILES.find(item => item.id === id);
        if (preset?.risk_percentage) {
            setInputs(previous => ({ ...previous, risk_percentage: String(preset.risk_percentage) }));
        }
    };

    const result = calculateRisk({
        ...inputs,
        stake_mode,
    });

    const options: TValidationOptions = { is_connected, is_logged_in, balance, currency };
    const stake_for_quote = result.suggested_stake ? String(result.suggested_stake) : quote_instrument.stake;
    const quote_params = { ...quote_instrument, stake: stake_for_quote };
    const quote_errors = validateInstrument(quote_params, { ...options, is_connected: true, is_logged_in: true });

    const getQuote = async () => {
        if (!is_connected || !is_logged_in) {
            setQuoteError(localize('A live quote needs the Deriv connection and a logged-in account.'));
            return;
        }
        if (quote_errors.length) {
            setQuoteError(quote_errors.join(' '));
            return;
        }
        setQuoteError('');
        setRequesting(true);
        const response = await requestProposal(quote_params, currency);
        setRequesting(false);
        if (response.ok) {
            setQuote(response.proposal);
            setInputs(previous => ({ ...previous, payout: String(response.proposal.payout) }));
        } else {
            setQuote(null);
            setQuoteError(response.error);
        }
    };

    const contract_label = getContractType(quote_instrument.contract_type)?.label ?? quote_instrument.contract_type;

    return (
        <div className='tt-page'>
            <AccountStrip
                loginid={loginid}
                balance={balance}
                currency={currency}
                connection_label={connection.label}
                connection_tone={connection.tone}
                is_logged_in={is_logged_in}
            />

            <div className='tt-grid tt-grid--risk'>
                <section className='tt-card' aria-label={localize('Risk settings')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Risk settings')}</h3>
                        <StatusPill tone='muted'>{localize('Estimate only')}</StatusPill>
                    </header>

                    <div className='tt-profiles' role='group' aria-label={localize('Risk profile')}>
                        {RISK_PROFILES.map(item => (
                            <button
                                key={item.id}
                                type='button'
                                className={`tt-profile ${profile === item.id ? 'is-active' : ''}`}
                                aria-pressed={profile === item.id}
                                onClick={() => chooseProfile(item.id)}
                            >
                                <strong>{item.label}</strong>
                                <small>{item.risk_percentage ? `${item.risk_percentage}%` : localize('Your value')}</small>
                            </button>
                        ))}
                    </div>
                    <p className='tt-note'>
                        {RISK_PROFILES.find(item => item.id === profile)?.description}{' '}
                        {localize('A profile is a set of numbers, not a promise.')}
                    </p>

                    <div className='tt-form tt-form--two'>
                        <Field label={localize('Account balance')} htmlFor='risk-balance'>
                            <input
                                id='risk-balance'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.balance}
                                onChange={event => setInput('balance', event.target.value)}
                            />
                        </Field>
                        <Field label={localize('Amount available for trading')} htmlFor='risk-available'>
                            <input
                                id='risk-available'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.available_amount}
                                onChange={event => setInput('available_amount', event.target.value)}
                            />
                        </Field>
                        <Field label={localize('Risk percentage')} htmlFor='risk-percentage'>
                            <input
                                id='risk-percentage'
                                className='tt-input'
                                type='number'
                                inputMode='decimal'
                                min={0.01}
                                max={100}
                                step='0.01'
                                value={inputs.risk_percentage}
                                onChange={event => setInput('risk_percentage', event.target.value)}
                            />
                        </Field>
                        <Field
                            label={localize('Stake method')}
                            htmlFor='risk-mode'
                            hint={
                                stake_mode === 'percent'
                                    ? localize('The stake follows the risk percentage.')
                                    : localize('You set the stake. Every limit still applies.')
                            }
                        >
                            <select
                                id='risk-mode'
                                className='tt-input tt-select'
                                value={stake_mode}
                                onChange={event => setStakeMode(event.target.value as TStakeMode)}
                            >
                                <option value='percent'>{localize('Percentage based')}</option>
                                <option value='fixed'>{localize('Fixed stake')}</option>
                            </select>
                        </Field>
                        <Field label={localize('Desired stake')} htmlFor='risk-stake'>
                            <input
                                id='risk-stake'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.desired_stake}
                                onChange={event => setInput('desired_stake', event.target.value)}
                            />
                        </Field>
                        <Field
                            label={localize('Expected payout')}
                            htmlFor='risk-payout'
                            hint={localize('Use a live quote, or type your own estimate.')}
                        >
                            <input
                                id='risk-payout'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.payout}
                                onChange={event => setInput('payout', event.target.value)}
                            />
                        </Field>
                        <Field label={localize('Take-profit target')} htmlFor='risk-take-profit'>
                            <input
                                id='risk-take-profit'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.take_profit}
                                onChange={event => setInput('take_profit', event.target.value)}
                            />
                        </Field>
                        <Field label={localize('Maximum acceptable loss')} htmlFor='risk-max-loss'>
                            <input
                                id='risk-max-loss'
                                className='tt-input'
                                type='number'
                                min={0}
                                step='0.01'
                                value={inputs.max_loss}
                                onChange={event => setInput('max_loss', event.target.value)}
                            />
                        </Field>
                    </div>
                </section>

                <section className='tt-card' aria-label={localize('Risk result')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Risk result')}</h3>
                        <StatusPill tone={quote ? 'success' : 'muted'}>
                            {quote ? localize('Payout from a live quote') : localize('Payout is an estimate or empty')}
                        </StatusPill>
                    </header>

                    {result.errors.length > 0 && (
                        <Alert tone='error' title={localize('Check the inputs')}>
                            <ul className='tt-list'>
                                {result.errors.map(error => (
                                    <li key={error}>{error}</li>
                                ))}
                            </ul>
                        </Alert>
                    )}

                    <dl className='tt-facts tt-facts--compact'>
                        <div>
                            <dt>{localize('Suggested stake')}</dt>
                            <dd>{formatMoney(result.suggested_stake, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Risk amount')}</dt>
                            <dd>{formatMoney(result.risk_amount, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Risk limit')}</dt>
                            <dd>{formatMoney(result.risk_budget, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Potential payout')}</dt>
                            <dd>{formatMoney(result.potential_payout, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Potential profit')}</dt>
                            <dd className='is-up'>{formatMoney(result.potential_profit, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Potential loss')}</dt>
                            <dd className='is-down'>{formatMoney(result.potential_loss, currency)}</dd>
                        </div>
                        <div>
                            <dt>{localize('Risk to reward')}</dt>
                            <dd>{result.risk_reward === null ? '—' : `1 : ${result.risk_reward}`}</dd>
                        </div>
                        <div>
                            <dt>{localize('Consecutive losses the limits allow')}</dt>
                            <dd>{result.losses_tolerated === null ? '—' : result.losses_tolerated}</dd>
                        </div>
                        <div>
                            <dt>{localize('Account exposure')}</dt>
                            <dd>{formatPercent(result.account_exposure)}</dd>
                        </div>
                    </dl>

                    {result.warnings.length > 0 && (
                        <Alert tone='warn' title={localize('Warnings')}>
                            <ul className='tt-list'>
                                {result.warnings.map(warning => (
                                    <li key={warning}>{warning}</li>
                                ))}
                            </ul>
                        </Alert>
                    )}

                    <p className='tt-note'>
                        {localize(
                            'The stake, the risk and the loss figures are estimates from your own inputs. Only a Deriv quote gives a real ask price and payout. A calculated stake does not remove trading risk.'
                        )}
                    </p>
                </section>

                <section className='tt-card' aria-label={localize('Live payout quote')}>
                    <header className='tt-card__head'>
                        <h3>{localize('Live payout quote')}</h3>
                        <StatusPill tone={quote ? 'success' : 'muted'}>
                            {quote ? localize('Live from Deriv') : localize('Optional')}
                        </StatusPill>
                    </header>

                    <div className='tt-form tt-form--two'>
                        <Field label={localize('Market')} htmlFor='risk-quote-market'>
                            <MarketSelect
                                id='risk-quote-market'
                                markets={markets}
                                value={quote_instrument.symbol}
                                onChange={symbol => {
                                    setQuoteInstrument(previous => ({ ...previous, symbol }));
                                    setQuote(null);
                                }}
                            />
                        </Field>
                        <Field label={localize('Contract type')} htmlFor='risk-quote-contract'>
                            <ContractSelect
                                id='risk-quote-contract'
                                value={quote_instrument.contract_type}
                                onChange={contract_type => {
                                    setQuoteInstrument(previous => ({ ...previous, contract_type }));
                                    setQuote(null);
                                }}
                            />
                        </Field>
                        <Field label={localize('Duration')} htmlFor='risk-quote-duration'>
                            <DurationInput
                                id='risk-quote-duration'
                                contract_type={quote_instrument.contract_type}
                                duration={quote_instrument.duration}
                                unit={quote_instrument.duration_unit}
                                onDurationChange={duration => {
                                    setQuoteInstrument(previous => ({ ...previous, duration }));
                                    setQuote(null);
                                }}
                                onUnitChange={duration_unit => {
                                    setQuoteInstrument(previous => ({ ...previous, duration_unit }));
                                    setQuote(null);
                                }}
                            />
                        </Field>
                        <Field label={localize('Stake for the quote')} htmlFor='risk-quote-stake'>
                            <input
                                id='risk-quote-stake'
                                className='tt-input'
                                type='number'
                                value={stake_for_quote}
                                readOnly
                                aria-label={localize('Stake for the quote')}
                            />
                        </Field>
                    </div>

                    <div className='tt-actions'>
                        <button
                            type='button'
                            className='tt-button tt-button--primary'
                            onClick={getQuote}
                            disabled={is_requesting || !is_connected || !is_logged_in || quote_errors.length > 0}
                        >
                            {is_requesting ? localize('Getting the quote...') : localize('Get the real payout')}
                        </button>
                    </div>

                    {quote_error && (
                        <Alert tone='error' title={localize('The quote failed')}>
                            {quote_error}
                        </Alert>
                    )}

                    {quote && (
                        <>
                            <dl className='tt-facts tt-facts--compact'>
                                <div>
                                    <dt>{localize('Contract')}</dt>
                                    <dd>{contract_label}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Ask price')}</dt>
                                    <dd>{formatMoney(quote.ask_price, currency)}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Payout from Deriv')}</dt>
                                    <dd>{formatMoney(quote.payout, currency)}</dd>
                                </div>
                                <div>
                                    <dt>{localize('Duration')}</dt>
                                    <dd>
                                        {quote_instrument.duration}{' '}
                                        {durationUnitLabel(quote_instrument.duration_unit).toLowerCase()}
                                    </dd>
                                </div>
                            </dl>
                            <p className='tt-note'>
                                {localize('The payout field now holds this real Deriv payout. The quote can change before a purchase.')}
                            </p>
                        </>
                    )}
                </section>
            </div>
        </div>
    );
};

export default RiskCalculator;
