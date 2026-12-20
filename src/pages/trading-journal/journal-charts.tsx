import React from 'react';
import { localize } from '@deriv-com/translations';
import { useDisplayMoney } from '@/utils/display-currency';
import {
    formatDay,
    formatDuration,
    TDailyPoint,
    TGroupPerformance,
    TCumulativePoint,
    TSessionSummary,
} from './journal-utils';

export const ChartEmpty = ({ title, children }: { title: string; children: React.ReactNode }) => (
    <div className='tj-chart-empty'>
        <strong>{title}</strong>
        <p>{children}</p>
    </div>
);

export const Sparkline = ({
    points,
    currency,
    label,
}: {
    points: TCumulativePoint[];
    currency: string;
    label: string;
}) => {
    const money = useDisplayMoney();
    const formatMoney = (value: number) => money.formatInDisplay(value, currency);
    if (points.length < 2) {
        return (
            <ChartEmpty title={localize('Not enough results yet')}>
                {localize('This chart needs at least two completed trades with a real result.')}
            </ChartEmpty>
        );
    }

    const values = [0, ...points.map(point => point.value)];
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const width = 100;
    const height = 38;
    const step = width / (values.length - 1);
    const coords = values
        .map((value, index) => `${(index * step).toFixed(2)},${(height - ((value - min) / span) * height).toFixed(2)}`)
        .join(' ');
    const zero_y = height - ((0 - min) / span) * height;
    const last = points[points.length - 1].value;

    return (
        <div className='tj-spark'>
            <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio='none' role='img' aria-label={label}>
                <line x1='0' y1={zero_y} x2={width} y2={zero_y} className='tj-spark__zero' vectorEffect='non-scaling-stroke' />
                <polyline points={coords} className='tj-spark__line' vectorEffect='non-scaling-stroke' />
            </svg>
            <div className='tj-spark__labels'>
                <span>{formatMoney(min)}</span>
                <strong className={last >= 0 ? 'is-up' : 'is-down'}>{formatMoney(last)}</strong>
                <span>{formatMoney(max)}</span>
            </div>
        </div>
    );
};

export const DailyBars = ({ points, currency }: { points: TDailyPoint[]; currency: string }) => {
    const money = useDisplayMoney();
    const formatMoney = (value: number) => money.formatInDisplay(value, currency);
    if (!points.length) {
        return (
            <ChartEmpty title={localize('No daily results yet')}>
                {localize('Finish a trade to see its day here.')}
            </ChartEmpty>
        );
    }

    const max = Math.max(...points.map(point => Math.abs(point.pl)), 1);
    const shown = points.slice(-14);

    return (
        <div className='tj-bars' role='img' aria-label={localize('Daily profit and loss')}>
            {shown.map(point => (
                <div className='tj-bars__item' key={point.date}>
                    <div className='tj-bars__track'>
                        <div
                            className={`tj-bars__bar ${point.pl >= 0 ? 'is-up' : 'is-down'}`}
                            style={{ height: `${Math.max(4, (Math.abs(point.pl) / max) * 100)}%` }}
                            title={`${point.date}: ${formatMoney(point.pl)}`}
                        />
                    </div>
                    <span className='tj-bars__value'>{formatMoney(point.pl)}</span>
                    <span className='tj-bars__label'>{formatDay(new Date(`${point.date}T12:00:00`).getTime())}</span>
                </div>
            ))}
        </div>
    );
};

export const DistributionBars = ({
    wins,
    losses,
    sold,
    open,
}: {
    wins: number;
    losses: number;
    sold: number;
    open: number;
}) => {
    const total = wins + losses + sold;
    if (!total) {
        return (
            <ChartEmpty title={localize('No closed trades yet')}>
                {localize('Win and loss counts appear after a trade closes.')}
            </ChartEmpty>
        );
    }

    const rows = [
        { label: localize('Won'), value: wins, tone: 'up' },
        { label: localize('Lost'), value: losses, tone: 'down' },
        { label: localize('Sold'), value: sold, tone: 'neutral' },
    ].filter(row => row.value > 0);

    return (
        <div className='tj-dist'>
            {rows.map(row => (
                <div className='tj-dist__row' key={row.label}>
                    <span>{row.label}</span>
                    <div className='tj-dist__track'>
                        <div
                            className={`tj-dist__bar is-${row.tone}`}
                            style={{ width: `${Math.max(6, (row.value / total) * 100)}%` }}
                        />
                    </div>
                    <strong>{row.value}</strong>
                </div>
            ))}
            {open > 0 && (
                <p className='tj-note'>
                    {open} {localize('open contract is not counted as a win or a loss.')}
                </p>
            )}
        </div>
    );
};

export const GroupTable = ({
    groups,
    currency,
    empty_title,
}: {
    groups: TGroupPerformance[];
    currency: string;
    empty_title: string;
}) => {
    const money = useDisplayMoney();
    const formatMoney = (value: number) => money.formatInDisplay(value, currency);
    if (!groups.length) {
        return <ChartEmpty title={empty_title}>{localize('Closed trades are needed to compare groups.')}</ChartEmpty>;
    }

    return (
        <div className='tj-mini-table' role='table'>
            <div className='tj-mini-table__row is-head' role='row'>
                <span role='columnheader'>{localize('Name')}</span>
                <span role='columnheader'>{localize('Trades')}</span>
                <span role='columnheader'>{localize('Win rate')}</span>
                <span role='columnheader'>{localize('Net P/L')}</span>
            </div>
            {groups.map(group => (
                <div className='tj-mini-table__row' role='row' key={group.key}>
                    <span role='cell' className='tj-mini-table__name' title={group.label}>
                        {group.label}
                    </span>
                    <span role='cell'>{group.trades}</span>
                    <span role='cell'>{group.win_rate === null ? '—' : `${group.win_rate}%`}</span>
                    <span role='cell' className={group.pl >= 0 ? 'is-up' : 'is-down'}>
                        {formatMoney(group.pl)}
                    </span>
                </div>
            ))}
        </div>
    );
};

export const SessionBars = ({ summaries, currency }: { summaries: TSessionSummary[]; currency: string }) => {
    const money = useDisplayMoney();
    const formatMoney = (value: number) => money.formatInDisplay(value, currency);
    const completed = summaries.filter(summary => summary.completed > 0 || summary.realised_pl !== 0);
    if (!completed.length) {
        return (
            <ChartEmpty title={localize('No sessions to compare')}>
                {localize('Start a session and complete a trade to compare sessions.')}
            </ChartEmpty>
        );
    }

    const shown = completed.slice(0, 8);
    const max = Math.max(...shown.map(summary => Math.abs(summary.realised_pl)), 1);

    return (
        <div className='tj-sessions-bars'>
            {shown.map(summary => (
                <div className='tj-sessions-bars__row' key={summary.session.id}>
                    <span className='tj-sessions-bars__label'>
                        {formatDay(summary.session.started_at)}
                        <small>{formatDuration(summary.duration_ms)}</small>
                    </span>
                    <div className='tj-sessions-bars__track'>
                        <div
                            className={`tj-sessions-bars__bar ${summary.realised_pl >= 0 ? 'is-up' : 'is-down'}`}
                            style={{ width: `${Math.max(5, (Math.abs(summary.realised_pl) / max) * 100)}%` }}
                        />
                    </div>
                    <span className={summary.realised_pl >= 0 ? 'is-up' : 'is-down'}>
                        {formatMoney(summary.realised_pl)}
                    </span>
                </div>
            ))}
        </div>
    );
};
