import classnames from 'classnames';
import ConvertedAmount from '@/components/display-amount/converted-amount';

import Text from '@/components/shared_ui/text';
import { LogTypes } from '@/external/bot-skeleton';
import { formatSignedAmountInDisplay, useDisplayMoney } from '@/utils/display-currency';
import { Localize, localize } from '@deriv-com/translations';
import { TFormatMessageProps } from '../journal.types';

const FormatMessage = ({ logType, className, extra }: TFormatMessageProps) => {
    const money = useDisplayMoney();
    const getLogMessage = () => {
        switch (logType) {
            case LogTypes.LOAD_BLOCK: {
                return localize('Blocks are loaded successfully');
            }
            case LogTypes.NOT_OFFERED: {
                return localize('Resale of this contract is not offered.');
            }
            case LogTypes.PURCHASE: {
                const { longcode, transaction_id } = extra;
                return (
                    <Localize
                        i18n_default_text='<0>Bought</0>: {{longcode}} (ID: {{transaction_id}})'
                        values={{ longcode, transaction_id }}
                        components={[<Text key={0} size='xxs' styles={{ color: 'var(--status-info)' }} />]}
                        options={{ interpolation: { escapeValue: false } }}
                    />
                );
            }
            case LogTypes.SELL: {
                const { sold_for, currency } = extra;
                const amount = Number(sold_for);
                return (
                    <Localize
                        i18n_default_text='<0>Sold for</0>: {{sold_for}}'
                        values={{
                            sold_for:
                                currency && Number.isFinite(amount)
                                    ? formatSignedAmountInDisplay(
                                          amount,
                                          currency,
                                          money.display_currency,
                                          money.per_usd
                                      ).replace(/^\+/, '')
                                    : sold_for,
                        }}
                        components={[<Text key={0} size='xxs' styles={{ color: 'var(--status-warning)' }} />]}
                    />
                );
            }
            case LogTypes.PROFIT: {
                const { currency, profit } = extra;
                return (
                    <>
                        Profit amount:{' '}
                        <strong>
                            <ConvertedAmount amount={Number(profit)} currency={currency} signed />
                        </strong>
                    </>
                );
            }
            case LogTypes.LOST: {
                const { currency, profit } = extra;
                return (
                    <>
                        Loss amount:{' '}
                        <strong>
                            <ConvertedAmount amount={Number(profit)} currency={currency} signed />
                        </strong>
                    </>
                );
            }
            case LogTypes.WELCOME_BACK: {
                const { current_currency } = extra;
                if (current_currency)
                    return (
                        <Localize
                            i18n_default_text='Welcome back! Your messages have been restored. You are using your {{current_currency}} account.'
                            values={{
                                current_currency,
                            }}
                        />
                    );
                return <Localize i18n_default_text='Welcome back! Your messages have been restored.' />;
            }

            case LogTypes.WELCOME: {
                const { current_currency } = extra;
                if (current_currency)
                    return (
                        <Localize
                            i18n_default_text='You are using your {{current_currency}} account.'
                            values={{
                                current_currency,
                            }}
                        />
                    );
                break;
            }
            default:
                return null;
        }
    };

    return <div className={classnames('journal__text', className)}>{getLogMessage()}</div>;
};

export default FormatMessage;
