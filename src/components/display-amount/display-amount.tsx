import { convertAmount, formatDisplayAmount, useDisplayCurrency } from '@/utils/display-currency';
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
    const { currency: display_currency, rates, error } = useDisplayCurrency();
    if (!currency || display_currency === currency) return null;

    const converted = convertAmount(amount, currency, display_currency, rates?.per_usd ?? null);
    const text = converted === null ? `${display_currency} rate unavailable` : `≈ ${formatDisplayAmount(converted, display_currency)}`;

    return (
        <span
            className={`display-amount ${className ?? ''}`.trim()}
            title={
                error
                    ? 'Exchange rates are not available. The real amount is unchanged.'
                    : `Display value only. Source: ${rates?.source ?? 'exchange-rate service'}.`
            }
        >
            {text}
        </span>
    );
};

export default DisplayAmount;
