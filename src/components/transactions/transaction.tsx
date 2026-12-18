import React from 'react';
import classNames from 'classnames';
import ContentLoader from 'react-content-loader';
import Money from '@/components/shared_ui/money';
import { TContractInfo } from '@/components/summary/summary-card.types';
import { getMarketName } from '@/components/shared';
import { popover_zindex } from '@/constants/z-indexes';
import { getContractTypeName } from '@/external/bot-skeleton';
import { isDbotRTL } from '@/external/bot-skeleton/utils/workspace';
import { LegacyRadioOffIcon, LegacyRadioOnIcon } from '@deriv/quill-icons';
import { Localize, localize } from '@deriv-com/translations';
import { MarketIcon } from '../market/market-icon';
import { convertDateFormat } from '../shared';
import Popover from '../shared_ui/popover';
import { TradeTypeIcon } from '../trade-type/trade-type-icon';

type TTransactionIconWithText = {
    icon: React.ReactElement;
    title: string;
    message?: React.ReactNode;
    className?: string;
};

type TPopoverItem = {
    icon?: React.ReactElement;
    title: string;
    children: React.ReactNode;
};

type TPopoverContent = {
    contract: TContractInfo;
};

type TTransaction = {
    contract?: TContractInfo | null;
    onClickTransaction?: (transaction_id: null | number) => void;
    active_transaction_id?: number | null;
};

const TransactionIconWithText = ({ icon, title, message, className }: TTransactionIconWithText) => (
    <React.Fragment>
        <Popover
            className={classNames(className, 'transactions__icon')}
            alignment={isDbotRTL() ? 'right' : 'left'}
            message={title}
            zIndex={popover_zindex.TRANSACTION.toString()}
        >
            {icon}
        </Popover>
        {message}
    </React.Fragment>
);

const TransactionFieldLoader = () => (
    <ContentLoader
        className='transactions__loader-text'
        height={10}
        width={80}
        speed={3}
        backgroundColor={'var(--general-section-2)'}
        foregroundColor={'var(--general-hover)'}
    >
        <rect x='0' y='0' rx='0' ry='0' width='100' height='12' />
    </ContentLoader>
);

const TransactionIconLoader = () => (
    <ContentLoader
        className='transactions__loader-icon'
        speed={3}
        width={24}
        height={24}
        backgroundColor={'var(--general-section-1)'}
        foregroundColor={'var(--general-hover)'}
    >
        <rect x='0' y='0' rx='5' ry='5' width='24' height='24' />
    </ContentLoader>
);

const PopoverItem = ({ icon, title, children }: TPopoverItem) => (
    <div className='transactions__popover-item'>
        {icon && <div className='transaction__popover-icon'>{icon}</div>}
        <div className='transactions__popover-details'>
            <div className='transactions__popover-title'>{title}</div>
            {children}
        </div>
    </div>
);

const formatContractTime = (value?: string | number) => {
    if (!value) return '—';
    const formatted = convertDateFormat(value, 'YYYY-M-D HH:mm:ss [GMT]', 'YYYY-MM-DD HH:mm:ss [GMT]');
    return formatted || String(value);
};

const formatMoneyValue = (value: unknown, currency?: string) => {
    const number = Number(value);
    if (!Number.isFinite(number)) return '—';
    return `${number.toFixed(2)}${currency ? ` ${currency}` : ''}`;
};

const PopoverContent = ({ contract }: TPopoverContent) => {
    const contract_id = contract.contract_id ?? contract.transaction_ids?.buy;
    const is_settled = !!contract.is_completed;
    const profit = Number(contract.profit) || 0;
    const status_text = is_settled ? (profit > 0 ? localize('Won') : localize('Lost')) : localize('Open');

    return (
        <div className='transactions__popover-content'>
            <PopoverItem title={<Localize i18n_default_text='Contract ID' />}>
                <div className='transactions__popover-value'>{contract_id ?? '—'}</div>
            </PopoverItem>
            <PopoverItem title={<Localize i18n_default_text='Market' />}>
                <div className='transactions__popover-value'>
                    {getMarketName(contract.underlying_symbol ?? '') ?? contract.underlying_symbol ?? '—'}
                </div>
            </PopoverItem>
            <PopoverItem title={<Localize i18n_default_text='Contract type' />}>
                <div className='transactions__popover-value'>{getContractTypeName(contract)}</div>
            </PopoverItem>
            <PopoverItem title={<Localize i18n_default_text='Status' />}>
                <div
                    className={classNames('transactions__popover-value', {
                        'transactions__pl--win': is_settled && profit >= 0,
                        'transactions__pl--loss': is_settled && profit < 0,
                    })}
                >
                    {is_settled ? (profit >= 0 ? `+${profit.toFixed(2)}` : `-${Math.abs(profit).toFixed(2)}`) : status_text}
                    {' · '}
                    {status_text}
                </div>
            </PopoverItem>
            {contract.transaction_ids && (
                <PopoverItem title={<Localize i18n_default_text='Reference IDs' />}>
                    {contract.transaction_ids.buy && (
                        <div className='transactions__popover-value'>
                            {`${contract.transaction_ids.buy} ${localize('(Buy)')}`}
                        </div>
                    )}
                    {contract.transaction_ids.sell && (
                        <div className='transactions__popover-value'>
                            {`${contract.transaction_ids.sell} ${localize('(Sell)')}`}
                        </div>
                    )}
                </PopoverItem>
            )}
            {contract.tick_count && (
                <PopoverItem title={localize('Duration')}>
                    <div className='transactions__popover-value'>{`${contract.tick_count} ${localize('ticks')}`}</div>
                </PopoverItem>
            )}
            {(contract.barrier && (
                <PopoverItem title={localize('Barrier')}>
                    <div className='transactions__popover-value'>{contract.barrier}</div>
                </PopoverItem>
            )) ||
                (contract.high_barrier && contract.low_barrier && (
                    <PopoverItem title={localize('Barriers')}>
                        <div className='transactions__popover-value'>{`${contract.high_barrier} ${localize(
                            '(High)'
                        )}`}</div>
                        <div className='transactions__popover-value'>{`${contract.low_barrier} ${localize('(Low)')}`}</div>
                    </PopoverItem>
                ))}
            <PopoverItem title={localize('Purchase time')}>
                <div className='transactions__popover-value'>
                    {formatContractTime(contract.purchase_time_display ?? contract.date_start)}
                </div>
            </PopoverItem>
            <PopoverItem title={localize('Settlement time')}>
                <div className='transactions__popover-value'>
                    {formatContractTime(contract.settlement_time_display ?? contract.exit_tick_time)}
                </div>
            </PopoverItem>
            <PopoverItem title={localize('Entry spot')}>
                <div className='transactions__popover-value'>{contract.entry_tick ?? '—'}</div>
                {contract.entry_tick_time && (
                    <div className='transactions__popover-value'>{formatContractTime(contract.entry_tick_time)}</div>
                )}
            </PopoverItem>
            <PopoverItem title={localize('Exit spot')}>
                <div className='transactions__popover-value'>{contract.exit_tick ?? '—'}</div>
                {contract.exit_tick_time && (
                    <div className='transactions__popover-value'>{formatContractTime(contract.exit_tick_time)}</div>
                )}
            </PopoverItem>
            <PopoverItem title={localize('Purchase price')}>
                <div className='transactions__popover-value'>
                    {formatMoneyValue(contract.buy_price, contract.currency)}
                </div>
            </PopoverItem>
            <PopoverItem title={localize('Potential payout')}>
                <div className='transactions__popover-value'>{formatMoneyValue(contract.payout, contract.currency)}</div>
            </PopoverItem>
            <PopoverItem title={localize('Actual profit/loss')}>
                <div
                    className={classNames('transactions__popover-value', {
                        'transactions__pl--win': is_settled && profit >= 0,
                        'transactions__pl--loss': is_settled && profit < 0,
                    })}
                >
                    {is_settled
                        ? `${profit >= 0 ? '+' : '-'}${Math.abs(profit).toFixed(2)}${contract.currency ? ` ${contract.currency}` : ''}`
                        : localize('Open contract — not settled yet')}
                </div>
            </PopoverItem>
        </div>
    );
};

const Transaction = ({ contract, active_transaction_id, onClickTransaction }: TTransaction) => {
    return (
        <Popover
            zIndex={popover_zindex.TRANSACTION.toString()}
            alignment={isDbotRTL() ? 'right' : 'left'}
            className='transactions__item-wrapper'
            is_open={!!(contract && active_transaction_id === contract?.transaction_ids?.buy)}
            message={contract && <PopoverContent contract={contract} />}
        >
            <div
                data-testid='dt_transactions_item'
                className='transactions__item'
                onClick={() => onClickTransaction && onClickTransaction(contract?.transaction_ids?.buy || null)}
            >
                <div className='transactions__cell transactions__trade-type'>
                    <div className='transactions__loader-container'>
                        {contract ? (
                            <TransactionIconWithText
                                icon={<MarketIcon type={contract.underlying} />}
                                title={contract.display_name || ''}
                            />
                        ) : (
                            <TransactionIconLoader />
                        )}
                    </div>
                    <div className='transactions__loader-container'>
                        {contract ? (
                            <TransactionIconWithText
                                icon={<TradeTypeIcon type={contract.contract_type || ''} size='sm' />}
                                title={getContractTypeName(contract)}
                            />
                        ) : (
                            <TransactionIconLoader />
                        )}
                    </div>
                </div>
                <div className='transactions__cell transactions__entry-spot'>
                    <TransactionIconWithText
                        icon={<LegacyRadioOnIcon height={10} width={10} />}
                        title={localize('Entry spot')}
                        message={contract ? (contract.entry_tick ?? '—') : <TransactionFieldLoader />}
                    />
                </div>
                <div className='transactions__cell transactions__exit-spot'>
                    <TransactionIconWithText
                        icon={<LegacyRadioOffIcon height={10} width={10} />}
                        title={localize('Exit spot')}
                        message={contract ? (contract.exit_tick ?? '—') : <TransactionFieldLoader />}
                    />
                </div>
                <div className='transactions__cell transactions__stake'>
                    {contract ? (
                        <Money amount={contract.buy_price} currency={contract.currency} show_currency />
                    ) : (
                        <TransactionFieldLoader />
                    )}
                </div>
                <div className='transactions__cell transactions__profit'>
                    {contract?.is_completed ? (
                        <div
                            className={classNames({
                                'transactions__profit--win': (Number(contract.profit) || 0) >= 0,
                                'transactions__profit--loss': (Number(contract.profit) || 0) < 0,
                            })}
                        >
                            <Money
                                amount={Math.abs(Number(contract.profit) || 0)}
                                currency={contract.currency}
                                show_currency
                            />
                        </div>
                    ) : contract ? (
                        <span className='transactions__open'>{localize('Open')}</span>
                    ) : (
                        <TransactionFieldLoader />
                    )}
                </div>
            </div>
        </Popover>
    );
};

export default Transaction;
