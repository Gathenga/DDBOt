import { convertAmount, formatDisplayAmount, useDisplayCurrency } from '@/utils/display-currency';
import CurrencyFlag from '../display-currency/currency-flag';
import './display-amount.scss';

type TDisplayAmount = {
    amount: number;
    currency: string;
    className?: string;
};

/**
 * Shows the converted display value next to a real amount.
 * The real amount and the Deriv account are never changed.
 */
const DisplayAmount = ({ amount, currency, className }: TDisplayAmount) => {
    const { currency: display_currency, rates, error, loading } = useDisplayCurrency();
    if (!currency || display_currency === currency) return null;

    const converted = convertAmount(amount, currency, display_currency, rates?.per_usd ?? null);
    const text =
        converted !== null
            ? `≈ ${formatDisplayAmount(converted, display_currency)}`
            : loading
              ? `Loading ${display_currency} rate…`
              : `${display_currency} rate unavailable`;

    return (
        <span
            className={`display-amount ${className ?? ''}`.trim()}
            title={
                error
                    ? 'Exchange rates are not available. The real amount is unchanged.'
                    : `Display value only. Source: ${rates?.source ?? 'exchange-rate service'}.`
            }
        >
            <span className='display-amount__flag' aria-hidden='true'>
                <CurrencyFlag code={display_currency} />
            </span>{' '}
            {text}
        </span>
    );
};

export default DisplayAmount;
