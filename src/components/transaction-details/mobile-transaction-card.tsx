import { ReactElement } from 'react';
import classNames from 'classnames';
import ContentLoader from 'react-content-loader';
import { getMarketName } from '@/components/shared';
import { getContractTypeName } from '@/external/bot-skeleton';
import { isDbotRTL } from '@/external/bot-skeleton/utils/workspace';
import { localize } from '@deriv-com/translations';
import { MarketIcon } from '../market/market-icon';
import { convertDateFormat } from '../shared';
import Popover from '../shared_ui/popover';
import { ContractVisual } from '../transactions/contract-visual';
import { TTransaction } from './transaction-details.types';

const PARENT_CLASS = 'transaction-details-modal-mobile';

type TCardRow = {
    title: string;
    label: string | number | ReactElement;
    right_aligned: boolean;
    large_title: boolean;
    loader: boolean;
};

const CellLoader = () => (
    <ContentLoader
        className='transactions__loader-text'
        data-testid='transaction_details_card_cell_loader'
        height={10}
        width={80}
        speed={3}
        foregroundColor={'var(--general-section-2)'}
        backgroundColor={'var(--general-hover)'}
    >
        <rect x='0' y='0' rx='0' ry='0' width='100' height='12' />
    </ContentLoader>
);

const CardColumn = ({
    label = '',
    large_title = false,
    right_aligned = false,
    title = '',
    loader = false,
}: Partial<TCardRow>) => (
    <div
        className={classNames(`${PARENT_CLASS}__card__column`, {
            [`${PARENT_CLASS}__right-align`]: right_aligned,
        })}
    >
        {title && (
            <div
                className={classNames({
                    [`${PARENT_CLASS}__small-title`]: !large_title,
                    [`${PARENT_CLASS}__large-title`]: large_title,
                })}
            >
                {localize(title)}
            </div>
        )}
        <div className={`${PARENT_CLASS}__label`}>{loader ? <CellLoader /> : label}</div>
    </div>
);

const IconContainer = ({ message, icon }: { message: string; icon: ReactElement }) => (
    <div className={classNames(`${PARENT_CLASS}__table-cell`, `${PARENT_CLASS}__table-cell__icon-wrapper`)}>
        {message && (
            <Popover alignment={isDbotRTL() ? 'left' : 'right'} message={message} zIndex='7'>
                {icon}
            </Popover>
        )}
    </div>
);

export default function MobileTransactionCards({ transaction }: { transaction: TTransaction }) {
    return (
        <div className={`${PARENT_CLASS}__card`} data-testid='dt_mobile_transaction_card'>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn
                    label={
                        <div className={`${PARENT_CLASS}__icon-wrapper`}>
                            <IconContainer
                                message={transaction?.display_name}
                                icon={<MarketIcon type={transaction?.underlying} size='md' />}
                            />
                            <ContractVisual
                                contract_type={transaction?.contract_type ?? ''}
                                entry={transaction?.entry_tick}
                                exit={transaction?.exit_tick}
                                barrier={transaction?.barrier}
                                is_open={!transaction?.is_completed}
                                size='md'
                            />
                        </div>
                    }
                />
            </div>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn
                    title='Market'
                    label={getMarketName(transaction?.underlying_symbol ?? '') ?? transaction?.underlying_symbol ?? '—'}
                />
                <CardColumn title='Contract type' label={getContractTypeName(transaction)} right_aligned />
            </div>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn title='Contract ID' label={transaction?.contract_id ?? transaction?.transaction_ids?.buy ?? '—'} />
                <CardColumn
                    title='Status'
                    label={
                        transaction?.is_completed
                            ? (Number(transaction?.profit) || 0) >= 0
                                ? localize('Won')
                                : localize('Lost')
                            : localize('Open')
                    }
                    right_aligned
                />
            </div>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn
                    title='Purchase time'
                    label={
                        convertDateFormat(
                            transaction?.date_start,
                            'YYYY-M-D HH:mm:ss [GMT]',
                            'YYYY-MM-DD HH:mm:ss [GMT]'
                        ) || '—'
                    }
                />
                <CardColumn
                    title='Settlement time'
                    label={
                        convertDateFormat(
                            transaction?.settlement_time_display ?? transaction?.exit_tick_time,
                            'YYYY-M-D HH:mm:ss [GMT]',
                            'YYYY-MM-DD HH:mm:ss [GMT]'
                        ) || '—'
                    }
                    right_aligned
                />
            </div>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn title='Entry Spot' label={transaction?.entry_tick ?? '—'} />
                <CardColumn title='Exit Spot' label={transaction?.exit_tick ?? '—'} right_aligned />
            </div>
            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn title='Buy Price' label={Math.abs(Number(transaction?.buy_price) || 0).toFixed(2)} />
                <CardColumn
                    title='Potential payout'
                    label={Math.abs(Number(transaction?.payout) || 0).toFixed(2)}
                    right_aligned
                />
            </div>

            <div className={`${PARENT_CLASS}__card__row`}>
                <CardColumn title='Profit / Loss' large_title />
                <CardColumn
                    label={
                        transaction?.is_completed ? (
                            <div
                                className={classNames({
                                    [`${PARENT_CLASS}__card__profit--win`]: (Number(transaction?.profit) || 0) >= 0,
                                    [`${PARENT_CLASS}__card__profit--loss`]: (Number(transaction?.profit) || 0) < 0,
                                })}
                            >
                                {Math.abs(Number(transaction?.profit) || 0).toFixed(2)}
                            </div>
                        ) : (
                            '—'
                        )
                    }
                    right_aligned
                />
            </div>
        </div>
    );
}
