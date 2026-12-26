import React from 'react';
import { formatNativeAmount, useDisplayMoney } from '@/utils/display-currency';
import {
    dismissCelebration,
    getCelebrationSoundSettings,
    type TCelebrationBulkSummary,
    type TCelebrationItem,
    type TCelebrationResult,
    type TCelebrationTakeProfit,
    useCelebrationStore,
} from './trade-celebration';
import './trade-celebration.scss';

const EXIT_MS = 320;

const WIN_CONFETTI_COLORS = ['#34d399', '#2dd4bf', '#5eead4', '#22d3ee', '#86efac', '#fde68a'];
const GOLD_CONFETTI_COLORS = [
    '#fbbf24',
    '#f59e0b',
    '#fde68a',
    '#f97316',
    '#facc15',
    '#c084fc',
    '#a855f7',
    '#fff7cc',
];
const SUMMARY_CONFETTI_COLORS = ['#fbbf24', '#f59e0b', '#fde68a', '#f97316', '#fff7cc', '#facc15'];

/** Stable pseudo-random values so confetti does not jump between renders. */
const confettiPieces = (seed: string, count: number, colors: string[]) => {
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
            delay: Math.round(rand2 * 1100),
            duration: 1700 + Math.round(rand * 1600),
            drift: Math.round((rand2 - 0.5) * 260),
            rotation: Math.round(rand * 720 - 360),
            size: 6 + Math.round(rand2 * 9),
            color: colors[index % colors.length],
            round: index % 3 === 0,
        };
    });
};

/** Floating light particles for the celebration card. */
const floatingParticles = (seed: string, count: number) => {
    let hash = 7;
    for (let index = 0; index < seed.length; index += 1) hash = (hash * 41 + seed.charCodeAt(index)) % 99991;
    return Array.from({ length: count }, (_, index) => {
        const rand = Math.abs((Math.sin(hash + index * 9.173) * 43758.5453) % 1);
        const rand2 = Math.abs((Math.sin(hash + index * 33.71) * 12543.123) % 1);
        return {
            id: index,
            left: Math.round(rand * 100),
            bottom: Math.round(rand2 * 40),
            size: 3 + Math.round(rand2 * 6),
            delay: Math.round(rand * 1600),
            duration: 2600 + Math.round(rand2 * 2400),
        };
    });
};

const useReducedMotion = () => {
    try {
        return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    } catch {
        return false;
    }
};

/** Profit counter that counts up when animations are allowed. */
const AnimatedAmount = ({
    value,
    formatter,
    animations,
    className,
    test_id,
}: {
    value: number;
    formatter: (amount: number) => string;
    animations: boolean;
    className?: string;
    test_id?: string;
}) => {
    const [display, setDisplay] = React.useState(value);

    React.useEffect(() => {
        if (!animations) {
            setDisplay(value);
            return;
        }
        let frame = 0;
        const started = typeof performance !== 'undefined' ? performance.now() : Date.now();
        const duration = 950;
        setDisplay(0);
        const tick = (now: number) => {
            const elapsed = Math.max(0, now - started);
            const progress = Math.min(1, elapsed / duration);
            const eased = 1 - Math.pow(1 - progress, 3);
            setDisplay(value * eased);
            if (progress < 1) frame = requestAnimationFrame(tick);
            else setDisplay(value);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [value, animations]);

    return (
        <strong className={className} data-testid={test_id}>
            {formatter(display)}
        </strong>
    );
};

const TrophyEmblem = ({ jackpot = false }: { jackpot?: boolean }) => (
    <span className={`tcel__emblem tcel__emblem--trophy${jackpot ? ' tcel__emblem--jackpot' : ''}`} aria-hidden='true'>
        <svg viewBox='0 0 64 64' role='presentation'>
            <defs>
                <linearGradient id={jackpot ? 'tcel-gold-jackpot' : 'tcel-gold'} x1='0' y1='0' x2='1' y2='1'>
                    <stop offset='0%' stopColor='#fff7d6' />
                    <stop offset='45%' stopColor={jackpot ? '#ffd24a' : '#fbbf24'} />
                    <stop offset='100%' stopColor={jackpot ? '#d97706' : '#b45309'} />
                </linearGradient>
            </defs>
            <path
                d='M20 10h24v14a12 12 0 0 1-24 0V10Z'
                fill={`url(#${jackpot ? 'tcel-gold-jackpot' : 'tcel-gold'})`}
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
            <rect x='23' y='44' width='18' height='6' rx='2' fill={`url(#${jackpot ? 'tcel-gold-jackpot' : 'tcel-gold'})`} />
            <path d='m32 16 2.4 4.9 5.4.8-3.9 3.8.9 5.4-4.8-2.6-4.8 2.6.9-5.4-3.9-3.8 5.4-.8L32 16Z' fill='#fffbeb' />
        </svg>
        {jackpot && (
            <span className='tcel__crown' aria-hidden='true'>
              </span>
        )}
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

const DismissButton = ({ label }: { label: string }) => (
    <button
        type='button'
        className='tcel__dismiss'
        aria-label={label}
        data-testid='trade-celebration-dismiss'
        onClick={event => {
            event.stopPropagation();
            dismissCelebration();
        }}
    >
        ×
    </button>
);

const Confetti = ({ seed, count, colors }: { seed: string; count: number; colors: string[] }) => {
    const pieces = React.useMemo(() => confettiPieces(seed, count, colors), [seed, count, colors]);
    return (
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
    );
};

const Particles = ({ seed, count, gold = false }: { seed: string; count: number; gold?: boolean }) => {
    const particles = React.useMemo(() => floatingParticles(seed, count), [seed, count]);
    return (
        <div className={`tcel__particles${gold ? ' tcel__particles--gold' : ''}`} aria-hidden='true'>
            {particles.map(particle => (
                <span
                    key={particle.id}
                    style={
                        {
                            left: `${particle.left}%`,
                            bottom: `${particle.bottom}%`,
                            width: `${particle.size}px`,
                            height: `${particle.size}px`,
                            animationDelay: `${particle.delay}ms`,
                            animationDuration: `${particle.duration}ms`,
                        } as React.CSSProperties
                    }
                />
            ))}
        </div>
    );
};

const ResultCard = ({
    event,
    leaving,
    money,
    motion,
}: {
    event: TCelebrationResult;
    leaving: boolean;
    money: ReturnType<typeof useDisplayMoney>;
    motion: boolean;
}) => {
    const won = event.outcome === 'won';
    const amount_text = money.formatSignedInDisplay(event.profit, event.currency);
    const native_text =
        money.display_currency !== event.currency ? formatNativeAmount(event.profit, event.currency) : '';

    return (
        <div
            className={`tcel__card tcel__card--${won ? 'win' : 'loss'}${leaving ? ' is-leaving' : ''}${motion ? '' : ' is-still'}`}
            role='status'
            aria-live='polite'
            data-testid='trade-celebration'
            data-outcome={event.outcome}
            onClick={dismissCelebration}
        >
            {won && (
                <>
                    <Confetti seed={event.id} count={34} colors={WIN_CONFETTI_COLORS} />
                    <Particles seed={event.id} count={14} />
                </>
            )}
            <div className='tcel__aura' aria-hidden='true' />
            <DismissButton label='Dismiss trade notification' />
            {won ? <TrophyEmblem /> : <LossEmblem />}
            <span className='tcel__headline'>{won ? 'TRADE WON! 🎉' : 'TRADE CLOSED'}</span>
            <AnimatedAmount
                value={event.profit}
                formatter={amount => (won ? money.formatSignedInDisplay(amount, event.currency) : amount_text)}
                animations={motion && won}
                className='tcel__amount'
                test_id='trade-celebration-amount'
            />
            {native_text && <span className='tcel__native'>{native_text}</span>}
            <span className='tcel__outcome'>{won ? 'PROFIT SECURED!' : 'TRADE RESULT: LOST'}</span>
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

const TakeProfitCard = ({
    event,
    leaving,
    money,
    motion,
}: {
    event: TCelebrationTakeProfit;
    leaving: boolean;
    money: ReturnType<typeof useDisplayMoney>;
    motion: boolean;
}) => {
    const amount_formatter = (amount: number) => `+${amount.toFixed(2)} ${event.currency} BAGGED 🤩`;
    const display_amount = (amount: number) => `+${amount.toFixed(2)} ${event.currency} BAGGED 🤩`;

    return (
        <div
            className={`tcel__card tcel__card--jackpot${leaving ? ' is-leaving' : ''}${motion ? '' : ' is-still'}`}
            role='status'
            aria-live='assertive'
            data-testid='trade-celebration-take-profit'
            data-outcome='take_profit'
            onClick={dismissCelebration}
        >
            {motion && (
                <>
                    <Confetti seed={event.id} count={72} colors={GOLD_CONFETTI_COLORS} />
                    <Particles seed={event.id} count={24} gold />
                </>
            )}
            <div className='tcel__aura tcel__aura--jackpot' aria-hidden='true' />
            <div className='tcel__jackpot-beam' aria-hidden='true' />
            <DismissButton label='Dismiss Take Profit notification' />
            <span className='tcel__jackpot-kicker'>🎉 JACKPOT!</span>
            <TrophyEmblem jackpot />
            <AnimatedAmount
                value={event.profit}
                formatter={amount => (motion ? display_amount(amount) : amount_formatter(event.profit))}
                animations={motion}
                className='tcel__jackpot-amount'
                test_id='trade-celebration-amount'
            />
            <span className='tcel__jackpot-title'>TAKE PROFIT HIT!</span>
            <span className='tcel__jackpot-text'>YOUR TARGET HAS BEEN REACHED.</span>
            <span className='tcel__jackpot-stopped'>BOT STOPPED SUCCESSFULLY.</span>
            <span className='tcel__jackpot-target'>
                Target {money.formatSignedInDisplay(event.target, event.currency)} reached · Final realized session profit
            </span>
        </div>
    );
};

const SummaryCard = ({
    summary,
    leaving,
    money,
    motion,
}: {
    summary: TCelebrationBulkSummary;
    leaving: boolean;
    money: ReturnType<typeof useDisplayMoney>;
    motion: boolean;
}) => {
    const positive = summary.total_profit >= 0;
    const amount_text = money.formatSignedInDisplay(summary.total_profit, summary.currency);

    return (
        <div
            className={`tcel__card tcel__card--summary ${positive ? 'is-positive' : 'is-negative'}${leaving ? ' is-leaving' : ''}${motion ? '' : ' is-still'}`}
            role='status'
            aria-live='polite'
            data-testid='trade-celebration-summary'
            onClick={dismissCelebration}
        >
            {positive && <Confetti seed={summary.id} count={24} colors={SUMMARY_CONFETTI_COLORS} />}
            <div className='tcel__aura' aria-hidden='true' />
            <DismissButton label='Dismiss bulk trade summary' />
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
    const settings = getCelebrationSoundSettings();
    if (typeof item.duration_ms === 'number' && Number.isFinite(item.duration_ms) && item.duration_ms >= 1000) {
        return item.duration_ms;
    }
    const base_ms = settings.duration * 1000;
    if (item.kind === 'take_profit') return Math.round(base_ms * 1.8);
    if (item.kind === 'bulk_summary') return Math.round(base_ms * 1.2);
    return item.outcome === 'won' ? base_ms : Math.min(base_ms, 3600);
};

/**
 * Global host that shows confirmed win, loss, bulk-summary and Take Profit
 * celebrations. It renders nothing until a real result arrives, so it adds no
 * work to normal pages. The overlay never blocks page controls.
 */
const CelebrationView = ({ item }: { item: TCelebrationItem }) => {
    const money = useDisplayMoney();
    const [leaving, setLeaving] = React.useState(false);
    const reduced_motion = useReducedMotion();
    const settings = getCelebrationSoundSettings();
    const motion = !reduced_motion && settings.animations && item.animations !== false;

    const total_ms = durationFor(item);

    React.useEffect(() => {
        setLeaving(false);
        const hide_timer = setTimeout(() => setLeaving(true), total_ms);
        const remove_timer = setTimeout(() => dismissCelebration(), total_ms + EXIT_MS);
        return () => {
            clearTimeout(hide_timer);
            clearTimeout(remove_timer);
        };
    }, [item, total_ms]);

    const kind_class =
        item.kind === 'take_profit' ? 'is-take-profit' : item.kind === 'result' && item.outcome === 'won' ? 'is-win' : 'is-neutral';

    return (
        <div
            className={`tcel-host ${kind_class}`}
            aria-live='polite'
            data-reduced-motion={reduced_motion ? 'true' : 'false'}
            data-animations={motion ? 'on' : 'off'}
        >
            {item.kind === 'result' ? (
                <ResultCard event={item} leaving={leaving} money={money} motion={motion} />
            ) : item.kind === 'take_profit' ? (
                <TakeProfitCard event={item} leaving={leaving} money={money} motion={motion} />
            ) : (
                <SummaryCard summary={item} leaving={leaving} money={money} motion={motion} />
            )}
        </div>
    );
};

const TradeCelebrationHost = () => {
    const { current } = useCelebrationStore();
    if (!current) return null;
    return <CelebrationView key={current.id} item={current} />;
};

export default TradeCelebrationHost;
