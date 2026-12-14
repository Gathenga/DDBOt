import React from 'react';
import { localize } from '@deriv-com/translations';
import DisplayAmount from '@/components/display-amount/display-amount';
import {
    CONTRACT_TYPES,
    durationUnitLabel,
    getDurationUnits,
    needsPrediction,
    TDurationUnit,
} from '../trading-tools-utils';

const CATEGORIES = Array.from(new Set(CONTRACT_TYPES.map(item => item.category)));

type TContractSelect = {
    id: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
};

export const ContractSelect = ({ id, value, onChange, disabled }: TContractSelect) => (
    <select
        id={id}
        className='tt-input tt-select'
        value={value}
        onChange={event => onChange(event.target.value)}
        disabled={disabled}
        aria-label={localize('Contract type')}
    >
        {CATEGORIES.map(category => (
            <optgroup key={category} label={category}>
                {CONTRACT_TYPES.filter(item => item.category === category).map(item => (
                    <option key={item.value} value={item.value}>
                        {item.label}
                    </option>
                ))}
            </optgroup>
        ))}
    </select>
);

type TDurationInput = {
    id: string;
    contract_type: string;
    duration: string;
    unit: TDurationUnit;
    onDurationChange: (value: string) => void;
    onUnitChange: (value: TDurationUnit) => void;
    disabled?: boolean;
};

export const DurationInput = ({
    id,
    contract_type,
    duration,
    unit,
    onDurationChange,
    onUnitChange,
    disabled,
}: TDurationInput) => {
    const units = getDurationUnits(contract_type);
    const safe_unit = units.includes(unit) ? unit : units[0];

    return (
        <div className='tt-pair'>
            <input
                id={id}
                className='tt-input'
                type='number'
                inputMode='numeric'
                min={1}
                step={1}
                value={duration}
                onChange={event => onDurationChange(event.target.value)}
                disabled={disabled}
                aria-label={localize('Duration')}
            />
            <select
                id={`${id}-unit`}
                className='tt-input tt-select'
                value={safe_unit}
                onChange={event => onUnitChange(event.target.value as TDurationUnit)}
                disabled={disabled}
                aria-label={localize('Duration unit')}
            >
                {units.map(unit_value => (
                    <option key={unit_value} value={unit_value}>
                        {durationUnitLabel(unit_value)}
                    </option>
                ))}
            </select>
        </div>
    );
};

type TStakeInput = {
    id: string;
    value: string;
    currency: string;
    onChange: (value: string) => void;
    disabled?: boolean;
};

export const StakeInput = ({ id, value, currency, onChange, disabled }: TStakeInput) => (
    <div className='tt-pair'>
        <input
            id={id}
            className='tt-input'
            type='number'
            inputMode='decimal'
            min={0}
            step='0.01'
            value={value}
            onChange={event => onChange(event.target.value)}
            disabled={disabled}
            aria-label={localize('Stake')}
        />
        <span className='tt-pair__unit'>{currency}</span>
    </div>
);

type TPredictionInput = {
    id: string;
    value: string;
    onChange: (value: string) => void;
    disabled?: boolean;
};

export const PredictionInput = ({ id, value, onChange, disabled }: TPredictionInput) => (
    <div className='tt-pair'>
        <input
            id={id}
            className='tt-input'
            type='number'
            inputMode='numeric'
            min={0}
            max={9}
            step={1}
            value={value}
            onChange={event => onChange(event.target.value)}
            disabled={disabled}
            aria-label={localize('Last digit prediction')}
        />
        <span className='tt-pair__unit'>{localize('digit')}</span>
    </div>
);

type TStatusPill = {
    tone: 'draft' | 'ready' | 'pending' | 'success' | 'error' | 'muted';
    children: React.ReactNode;
};

export const StatusPill = ({ tone, children }: TStatusPill) => (
    <span className={`tt-pill tt-pill--${tone}`}>{children}</span>
);

type TField = {
    label: string;
    hint?: string;
    htmlFor?: string;
    children: React.ReactNode;
    error?: string;
};

export const Field = ({ label, hint, htmlFor, children, error }: TField) => (
    <div className='tt-field'>
        <label className='tt-field__label' htmlFor={htmlFor}>
            {label}
        </label>
        {children}
        {hint && <p className='tt-field__hint'>{hint}</p>}
        {error && <p className='tt-field__error'>{error}</p>}
    </div>
);

type TAccountStrip = {
    loginid: string;
    balance: number;
    currency: string;
    connection_label: string;
    connection_tone: 'live' | 'warn' | 'down';
    is_logged_in: boolean;
    children?: React.ReactNode;
};

export const AccountStrip = ({
    loginid,
    balance,
    currency,
    connection_label,
    connection_tone,
    is_logged_in,
    children,
}: TAccountStrip) => (
    <div className='tt-account'>
        <div className='tt-account__fact'>
            <span>{localize('Account')}</span>
            <strong>{is_logged_in ? loginid : localize('Not logged in')}</strong>
        </div>
        <div className='tt-account__fact'>
            <span>{localize('Balance')}</span>
            <strong>
                {is_logged_in ? `${Number(balance).toFixed(2)} ${currency}` : '—'}
                {is_logged_in && <DisplayAmount amount={Number(balance)} currency={currency} />}
            </strong>
        </div>
        <div className='tt-account__fact'>
            <span>{localize('Deriv connection')}</span>
            <strong className={`tt-account__status is-${connection_tone}`}>
                <i aria-hidden='true' />
                {connection_label}
            </strong>
        </div>
        {children}
    </div>
);

type TConfirmDialog = {
    is_open: boolean;
    title: string;
    children: React.ReactNode;
    confirm_label: string;
    cancel_label?: string;
    is_busy?: boolean;
    on_confirm: () => void;
    on_cancel: () => void;
};

export const ConfirmDialog = ({
    is_open,
    title,
    children,
    confirm_label,
    cancel_label,
    is_busy,
    on_confirm,
    on_cancel,
}: TConfirmDialog) => {
    React.useEffect(() => {
        if (!is_open) return;
        const on_key = (event: KeyboardEvent) => {
            if (event.key === 'Escape') on_cancel();
        };
        document.addEventListener('keydown', on_key);
        return () => document.removeEventListener('keydown', on_key);
    }, [is_open, on_cancel]);

    if (!is_open) return null;

    return (
        <div className='tt-dialog' role='presentation' onMouseDown={event => event.target === event.currentTarget && on_cancel()}>
            <div className='tt-dialog__panel' role='dialog' aria-modal='true' aria-label={title}>
                <h3 className='tt-dialog__title'>{title}</h3>
                <div className='tt-dialog__body'>{children}</div>
                <div className='tt-dialog__actions'>
                    <button type='button' className='tt-button' onClick={on_cancel} disabled={is_busy}>
                        {cancel_label ?? localize('Cancel')}
                    </button>
                    <button
                        type='button'
                        className='tt-button tt-button--primary'
                        onClick={on_confirm}
                        disabled={is_busy}
                    >
                        {is_busy ? localize('Working...') : confirm_label}
                    </button>
                </div>
            </div>
        </div>
    );
};

type TAlert = {
    tone: 'info' | 'warn' | 'error' | 'success';
    title?: string;
    children: React.ReactNode;
};

export const Alert = ({ tone, title, children }: TAlert) => (
    <div className={`tt-alert tt-alert--${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
        {title && <strong>{title}</strong>}
        <span>{children}</span>
    </div>
);

export const EmptyToolsState = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div className='tt-empty'>
        <strong>{title}</strong>
        <p>{children}</p>
    </div>
);

export { needsPrediction };
