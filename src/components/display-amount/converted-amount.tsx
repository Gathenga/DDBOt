import {
    formatAmountInDisplay,
    formatNativeAmount,
    formatSignedAmountInDisplay,
    isDisplayCurrency,
    useDisplayMoney,
} from '@/utils/display-currency';
import './display-amount.scss';

type TConvertedAmount = {
    amount: number | null | undefined;
    currency: string;
    signed?: boolean;
    className?: string;
    show_native?: boolean;
    native_class_name?: string;
};

/**
 * Shows a real amount in the selected display currency, with the original
 * Deriv amount as a secondary line when the display currency is different.
 * It never changes the underlying amount or the account currency.
 */
const ConvertedAmount = ({
    amount,
    currency,
    signed = false,
    className,
    show_native = true,
    native_class_name,
}: TConvertedAmount) => {
    const { display_currency, per_usd, convert } = useDisplayMoney();
    if (amount === null || amount === undefined || !Number.isFinite(Number(amount))) {
        return <span className={classNamesLocal('converted-amount', className)}>—</span>;
    }
    const value = Number(amount);
    const native = String(currency || '').toUpperCase();
    const differs = !!native && isDisplayCurrency(display_currency) && display_currency !== native;
    const converted = differs ? convert(value, native) : null;
    const primary = signed
        ? formatSignedAmountInDisplay(value, native, display_currency, per_usd)
        : formatAmountInDisplay(value, native, display_currency, per_usd);

    return (
        <span
            className={classNamesLocal('converted-amount', className)}
            title={
                differs
                    ? `Display value only. Original Deriv amount: ${formatNativeAmount(value, native)}.`
                    : undefined
            }
            data-display-only={differs ? 'true' : undefined}
        >
            <span className='converted-amount__display'>{primary}</span>
            {show_native && differs && converted !== null && (
                <small className={classNamesLocal('converted-amount__native', native_class_name)}>
                    {formatNativeAmount(value, native)}
                </small>
            )}
        </span>
    );
};

const classNamesLocal = (...values: Array<string | undefined>) => values.filter(Boolean).join(' ');

export default ConvertedAmount;
