import React from 'react';
import { formatNativeAmount, useDisplayMoney } from '@/utils/display-currency';
import {
    dismissCelebration,
    type TCelebrationBulkSummary,
    type TCelebrationItem,
    type TCelebrationResult,
    useCelebrationStore,
} from './trade-celebration';
import './trade-celebration.scss';

const WIN_DURATION_MS = 3600;
const LOSS_DURATION_MS = 3000;
const SUMMARY_DURATION_MS = 4200;
const EXIT_MS = 280;

const CONFETTI_COLORS = ['#fbbf24', '#f59e0b', '#fde68a', '#f97316', '#fff7cc', '#facc15'];

/** Stable pseudo-random values so confetti does not jump between renders. */
const confettiPieces = (seed: string, count: number) => {
    let hash = 0;
    for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) % 100000;
    return Array.from({ length: count }, (_, index) => {
        const value = (Math.sin(hash + index * 12.9898) * 43758.5453) % 1;
        const rand = Math.abs(value);
        const value2 = (Math.sin(hash + index * 78.233) * 12543.123) % 1;
        const rand2 = Math.abs(value2);
        return {
            id: index,
            left: Math.round(rand * 100),
            delay: Math.round(rand2 * 900),
            duration: 1700 + Math.round(rand * 1400),
            drift: Math.round((rand2 - 0.5) * 220),
            rotation: Math.round(rand * 720 - 360),
            size: 6 + Math.round(rand2 * 8),
            color: CONFETTI_COLORS[index % CONFETTI_COLORS.length],
            round: index % 3 === 0,
        };
    });
};

const TrophyEmblem = () => (
    <span className='tcel__emblem tcel__emblem--trophy' aria-hidden='true'>
        <svg viewBox='0 0 64 64' role='presentation'>
            <defs>
                <linearGradient id='tcel-gold' x1='0' y1='0' x2='1' y2='1'>
                    <stop offset='0%' stopColor='#fff3bf' />
                    <stop offset='45%' stopColor='#fbbf24' />
                    <stop offset='100%' stopColor='#b45309' />
                </linearGradient>
            </defs>
            <path
                d='M20 10h24v14a12 12 0 0 1-24 0V10Z'
                fill='url(#tcel-gold)'
                stroke='#fde68a'
                strokeWidth='2'
            />
            <path
                d='M20 14h-8a10 10 0 0 0 10 14M44 14h8a10 10 0 0 1-10 14'
                fill='none'
                stroke='#fbbf24'
                strokeWidth='3.2'
                strokeLinecap='round'
            />
            <path d='M32 36v10M22 54h20' stroke='#fbbf24' strokeWidth='4' strokeLinecap='round' />
            <rect x='23' y='44' width='18' height='6' rx='2' fill='url(#tcel-gold)' />
            <path d='m32 16 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8L32 16Z' fill='#fffbeb' />
        </svg>
    </span>
);

const LossEmblem = () => (
    <span className='tcel__emblem tcel__emblem--loss' aria-hidden='true'>
        <svg viewBox='0 0 64 64' role='presentation'>
            <defs>
                <linearGradient id='tcel-ember' x1='0' y1='0' x2='1' y2='1'>
                    <stop offset='0%' stopColor='#fdba74' />
                    <stop offset='55%' stopColor='#f97316' />
                    <stop offset='100%' stopColor='#b91c1c' />
                </linearGradient>
            </defs>
            <circle cx='32' cy='32' r='24' fill='rgba(185,28,28,0.18)' stroke='url(#tcel-ember)' strokeWidth='3' />
            <path d='M22 25l20 14M42 25 22 39' stroke='#fecaca' strokeWidth='4' strokeLinecap='round' />
        </svg>
    </span>
);

const ResultCard = ({
    event,
    leaving,
    money,
}: {
    event: TCelebrationResult;
    leaving: boolean;
    money: ReturnType<typeof useDisplayMoney>;
}) => {
    const won = event.outcome === 'won';
    const pieces = React.useMemo(() => (won ? confettiPieces(event.id, 30) : []), [event.id, won]);
    const amount_text = money.formatSignedInDisplay(event.profit, event.currency);
    const native_text =
        money.display_currency !== event.currency ? formatNativeAmount(event.profit, event.currency) : '';

    return (
        <div
            className={`tcel__card tcel__card--${won ? 'win' : 'loss'}${leaving ? ' is-leaving' : ''}`}
            role='status'
            aria-live='polite'
            data-testid='trade-celebration'
            data-outcome={event.outcome}
            onClick={dismissCelebration}
        >
            {won && (
                <div className='tcel__confetti' aria-hidden='true'>
                    {pieces.map(piece => (
                        <i
                            key={piece.id}
                            style={
                                {
                                    left: `${piece.left}%`,
                                    width: `${piece.size}px`,
                                    height: `${piece.round ? piece.size : piece.size * 1.8}px`,
                                    background: piece.color,
                                    borderRadius: piece.round ? '50%' : '2px',
                                    animationDelay: `${piece.delay}ms`,
                                    animationDuration: `${piece.duration}ms`,
                                    '--tcel-drift': `${piece.drift}px`,
                                    '--tcel-rot': `${piece.rotation}deg`,
                                } as React.CSSProperties
                            }
                        />
                    ))}
                </div>
            )}
            <div className='tcel__aura' aria-hidden='true' />
            {won ? <TrophyEmblem /> : <LossEmblem />}
            <span className='tcel__headline'>{won ? 'WIN!' : 'LOSS'}</span>
            <strong className='tcel__amount' data-testid='trade-celebration-amount'>
                {amount_text}
            </strong>
            {native_text && <span className='tcel__native'>{native_text}</span>}
            <span className='tcel__outcome'>TRADE RESULT: {won ? 'WON' : 'LOST'}</span>
            {event.market_name && (
                <span className='tcel__meta'>
                    {event.market_name}
                    {event.rule_label ? ` · ${event.rule_label}` : ''}
                </span>
            )}
            <span className='tcel__contract'>Contract {event.contract_id}</span>
        </div>
    );
};

const SummaryCard = ({
    summary,
    leaving,
    money,
}: {
    summary: TCelebrationBulkSummary;
    leaving: boolean;
    money: ReturnType<typeof useDisplayMoney>;
}) => {
    const positive = summary.total_profit >= 0;
    const pieces = React.useMemo(() => (positive ? confettiPieces(summary.id, 22) : []), [summary.id, positive]);
    const amount_text = money.formatSignedInDisplay(summary.total_profit, summary.currency);

    return (
        <div
            className={`tcel__card tcel__card--summary ${positive ? 'is-positive' : 'is-negative'}${leaving ? ' is-leaving' : ''}`}
            role='status'
            aria-live='polite'
            data-testid='trade-celebration-summary'
            onClick={dismissCelebration}
        >
            {positive && (
                <div className='tcel__confetti' aria-hidden='true'>
                    {pieces.map(piece => (
                        <i
                            key={piece.id}
                            style={
                                {
                                    left: `${piece.left}%`,
                                    width: `${piece.size}px`,
                                    height: `${piece.size * 1.7}px`,
                                    background: piece.color,
                                    borderRadius: piece.round ? '50%' : '2px',
                                    animationDelay: `${piece.delay}ms`,
                                    animationDuration: `${piece.duration}ms`,
                                    '--tcel-drift': `${piece.drift}px`,
                                    '--tcel-rot': `${piece.rotation}deg`,
                                } as React.CSSProperties
                            }
                        />
                    ))}
                </div>
            )}
            <div className='tcel__aura' aria-hidden='true' />
            <span className='tcel__summary-kicker'>BULK TRADE SUMMARY</span>
            <strong className='tcel__summary-net'>{amount_text}</strong>
            <div className='tcel__summary-grid'>
                <div>
                    <span>Won</span>
                    <strong className='is-win'>{summary.won}</strong>
                </div>
                <div>
                    <span>Lost</span>
                    <strong className='is-loss'>{summary.lost}</strong>
                </div>
                <div>
                    <span>Settled</span>
                    <strong>{summary.settled}</strong>
                </div>
            </div>
            <span className='tcel__outcome'>
                All {summary.settled} contract{summary.settled === 1 ? '' : 's'} settled
            </span>
        </div>
    );
};

const durationFor = (item: TCelebrationItem): number => {
    if (item.kind === 'bulk_summary') return SUMMARY_DURATION_MS;
    return item.outcome === 'won' ? WIN_DURATION_MS : LOSS_DURATION_MS;
};

/**
 * Global host that shows confirmed win, loss and bulk-summary celebrations.
 * Mount this once near the app root.
 */
const CelebrationView = ({ item }: { item: TCelebrationItem }) => {
    const money = useDisplayMoney();
    const [leaving, setLeaving] = React.useState(false);

    React.useEffect(() => {
        setLeaving(false);
        const hide_timer = setTimeout(() => setLeaving(true), durationFor(item));
        const remove_timer = setTimeout(() => dismissCelebration(), durationFor(item) + EXIT_MS);
        return () => {
            clearTimeout(hide_timer);
            clearTimeout(remove_timer);
        };
    }, [item]);

    const reduced_motion = (() => {
        try {
            return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
        } catch {
            return false;
        }
    })();

    return (
        <div className='tcel-host' aria-live='polite' data-reduced-motion={reduced_motion ? 'true' : 'false'}>
            {item.kind === 'result' ? (
                <ResultCard event={item} leaving={leaving} money={money} />
            ) : (
                <SummaryCard summary={item} leaving={leaving} money={money} />
            )}
        </div>
    );
};

/**
 * Global host that shows confirmed win, loss and bulk-summary celebrations.
 * Mount this once near the app root. It renders nothing until a real
 * settlement arrives, so it adds no work to normal pages.
 */
const TradeCelebrationHost = () => {
    const { current } = useCelebrationStore();
    if (!current) return null;
    return <CelebrationView key={current.id} item={current} />;
};

export default TradeCelebrationHost;
