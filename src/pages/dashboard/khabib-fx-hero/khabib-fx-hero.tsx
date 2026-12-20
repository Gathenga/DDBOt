import React from 'react';
import './khabib-fx-hero.scss';

const KhabibEmblem = () => (
    <svg
        className='kfh-emblem'
        viewBox='0 0 120 120'
        role='img'
        aria-label='Khabib FX Trading Hub emblem: an upward market trend inside a geometric shield'
    >
        <defs>
            <linearGradient id='kfh-emblem-glass' x1='14' y1='8' x2='106' y2='112' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#dbeafe' stopOpacity='0.26' />
                <stop offset='0.5' stopColor='#7c3aed' stopOpacity='0.18' />
                <stop offset='1' stopColor='#0b1b45' stopOpacity='0.5' />
            </linearGradient>
            <linearGradient id='kfh-emblem-border' x1='12' y1='10' x2='108' y2='112' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#93c5fd' />
                <stop offset='0.48' stopColor='#a78bfa' />
                <stop offset='1' stopColor='#f6d365' />
            </linearGradient>
            <linearGradient id='kfh-emblem-trend' x1='28' y1='82' x2='94' y2='32' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#67e8f9' />
                <stop offset='0.55' stopColor='#a78bfa' />
                <stop offset='1' stopColor='#f6d365' />
            </linearGradient>
            <radialGradient id='kfh-emblem-core' cx='0' cy='0' r='1' gradientUnits='userSpaceOnUse' gradientTransform='translate(60 61) rotate(90) scale(39)'>
                <stop offset='0' stopColor='#60a5fa' stopOpacity='0.34' />
                <stop offset='0.55' stopColor='#7c3aed' stopOpacity='0.2' />
                <stop offset='1' stopColor='#060b1c' stopOpacity='0' />
            </radialGradient>
            <linearGradient id='kfh-emblem-candle-up' x1='0' y1='0' x2='0' y2='1'>
                <stop offset='0' stopColor='#93c5fd' />
                <stop offset='1' stopColor='#22d3ee' />
            </linearGradient>
            <linearGradient id='kfh-emblem-candle-down' x1='0' y1='0' x2='0' y2='1'>
                <stop offset='0' stopColor='#c4b5fd' />
                <stop offset='1' stopColor='#7c3aed' />
            </linearGradient>
            <filter id='kfh-emblem-glow' x='-40%' y='-40%' width='180%' height='180%'>
                <feGaussianBlur stdDeviation='2' result='blur' />
                <feMerge>
                    <feMergeNode in='blur' />
                    <feMergeNode in='SourceGraphic' />
                </feMerge>
            </filter>
        </defs>

        <path
            d='M60 7L101.6 30.5V85.5L60 113L18.4 85.5V30.5L60 7Z'
            fill='url(#kfh-emblem-glass)'
            stroke='url(#kfh-emblem-border)'
            strokeWidth='1.8'
        />
        <path
            d='M60 18L91.6 35.8V80.2L60 101L28.4 80.2V35.8L60 18Z'
            fill='none'
            stroke='#dbeafe'
            strokeOpacity='0.16'
            strokeWidth='1'
        />
        <circle cx='60' cy='61' r='39' fill='url(#kfh-emblem-core)' />

        <path d='M24 36L60 16L96 36' fill='none' stroke='#ffffff' strokeOpacity='0.36' strokeWidth='1.6' strokeLinecap='round' />
        <path d='M60 25V97' fill='none' stroke='#bfdbfe' strokeOpacity='0.16' strokeWidth='1' strokeDasharray='3 4' />
        <path d='M34 60H86' fill='none' stroke='#bfdbfe' strokeOpacity='0.13' strokeWidth='1' strokeDasharray='3 4' />

        {/* Market candlesticks. */}
        <g filter='url(#kfh-emblem-glow)'>
            <line x1='38' y1='49' x2='38' y2='82' stroke='#93c5fd' strokeOpacity='0.65' strokeWidth='1.4' />
            <rect x='34.6' y='57' width='6.8' height='17' rx='1.8' fill='url(#kfh-emblem-candle-up)' />

            <line x1='50' y1='42' x2='50' y2='76' stroke='#c4b5fd' strokeOpacity='0.65' strokeWidth='1.4' />
            <rect x='46.6' y='49' width='6.8' height='19' rx='1.8' fill='url(#kfh-emblem-candle-down)' />

            <line x1='62' y1='35' x2='62' y2='67' stroke='#93c5fd' strokeOpacity='0.65' strokeWidth='1.4' />
            <rect x='58.6' y='43' width='6.8' height='16' rx='1.8' fill='url(#kfh-emblem-candle-up)' />

            <line x1='74' y1='28' x2='74' y2='56' stroke='#f6d365' strokeOpacity='0.68' strokeWidth='1.4' />
            <rect x='70.6' y='34' width='6.8' height='14' rx='1.8' fill='#f6d365' fillOpacity='0.9' />
        </g>

        {/* Ascending trend line and arrow. */}
        <g filter='url(#kfh-emblem-glow)'>
            <path
                d='M27 85L40 72L51 77L65 59L78 62L94 37'
                fill='none'
                stroke='url(#kfh-emblem-trend)'
                strokeWidth='2.8'
                strokeLinecap='round'
                strokeLinejoin='round'
            />
            <path d='M84.5 36.5L94 37L92.8 46.5' fill='none' stroke='#f6d365' strokeWidth='2.8' strokeLinecap='round' strokeLinejoin='round' />
            <circle cx='65' cy='59' r='2.4' fill='#e0f2fe' />
            <circle cx='94' cy='37' r='2.8' fill='#fde68a' />
        </g>

        <path d='M29 42L44 24' fill='none' stroke='#ffffff' strokeOpacity='0.34' strokeWidth='2' strokeLinecap='round' />
        <circle cx='90' cy='88' r='2.1' fill='#fde68a' opacity='0.85' />
        <circle cx='30' cy='76' r='1.4' fill='#93c5fd' opacity='0.8' />
    </svg>
);

const CANDLE_PATTERN = [
    { x: 54, open: 88, close: 62, high: 52, low: 98, up: true },
    { x: 88, open: 68, close: 80, high: 58, low: 90, up: false },
    { x: 122, open: 76, close: 48, high: 38, low: 84, up: true },
    { x: 156, open: 52, close: 66, high: 42, low: 74, up: false },
    { x: 190, open: 62, close: 36, high: 26, low: 70, up: true },
    { x: 224, open: 40, close: 54, high: 30, low: 64, up: false },
    { x: 258, open: 50, close: 28, high: 18, low: 58, up: true },
    { x: 292, open: 32, close: 44, high: 22, low: 52, up: false },
    { x: 326, open: 38, close: 20, high: 12, low: 46, up: true },
];

const CandlePattern = () => (
    <svg viewBox='0 0 400 120' fill='none' aria-hidden='true'>
        {CANDLE_PATTERN.map((candle, index) => {
            const top = Math.min(candle.open, candle.close);
            const height = Math.max(5, Math.abs(candle.close - candle.open));
            return (
                <g key={candle.x} opacity={0.78 + (index % 3) * 0.07}>
                    <line
                        x1={candle.x}
                        y1={candle.high}
                        x2={candle.x}
                        y2={candle.low}
                        stroke={candle.up ? '#67e8f9' : '#c4b5fd'}
                        strokeWidth='1.6'
                    />
                    <rect
                        x={candle.x - 5}
                        y={top}
                        width='10'
                        height={height}
                        rx='2.4'
                        fill={candle.up ? '#60a5fa' : '#8b5cf6'}
                        fillOpacity='0.72'
                    />
                </g>
            );
        })}
    </svg>
);

const TrendLines = () => (
    <svg viewBox='0 0 900 300' fill='none' aria-hidden='true'>
        <defs>
            <linearGradient id='kfh-trend-blue' x1='0' y1='0' x2='900' y2='0' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#67e8f9' stopOpacity='0.1' />
                <stop offset='0.45' stopColor='#60a5fa' stopOpacity='0.95' />
                <stop offset='0.8' stopColor='#a78bfa' stopOpacity='0.8' />
                <stop offset='1' stopColor='#f6d365' stopOpacity='0.4' />
            </linearGradient>
            <linearGradient id='kfh-trend-gold' x1='0' y1='0' x2='900' y2='0' gradientUnits='userSpaceOnUse'>
                <stop offset='0' stopColor='#a78bfa' stopOpacity='0.05' />
                <stop offset='0.5' stopColor='#a78bfa' stopOpacity='0.75' />
                <stop offset='1' stopColor='#f6d365' stopOpacity='0.9' />
            </linearGradient>
        </defs>
        <path
            className='kfh__trend-line kfh__trend-line--main'
            d='M20 250L110 214L188 232L278 176L352 196L446 130L532 148L630 92L724 108L820 44L880 28'
            stroke='url(#kfh-trend-blue)'
            strokeWidth='2.4'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeDasharray='12 11'
        />
        <path
            className='kfh__trend-line kfh__trend-line--soft'
            d='M20 280L128 252L224 264L318 218L420 236L520 180L620 192L730 138L840 118L880 104'
            stroke='url(#kfh-trend-gold)'
            strokeWidth='1.5'
            strokeLinecap='round'
            strokeLinejoin='round'
            strokeDasharray='4 12'
        />
        <path
            d='M20 250L110 214L188 232L278 176L352 196L446 130L532 148L630 92L724 108L820 44L880 28V300H20Z'
            fill='url(#kfh-trend-blue)'
            opacity='0.07'
        />
    </svg>
);

const PARTICLES = Array.from({ length: 16 }, (_, index) => ({
    left: `${(index * 37 + 9) % 100}%`,
    top: `${(index * 53 + 6) % 100}%`,
    delay: `${(index * 0.7) % 8}s`,
    duration: `${9 + (index % 5) * 1.7}s`,
    size: `${2 + (index % 3)}px`,
}));

const KhabibFxHero = () => (
    <section className='kfh' data-testid='khabib-fx-hero' aria-label='Khabib FX Trading Hub'>
        <div className='kfh__background' aria-hidden='true'>
            <span className='kfh__orb kfh__orb--blue' />
            <span className='kfh__orb kfh__orb--violet' />
            <span className='kfh__orb kfh__orb--gold' />
            <span className='kfh__grid' />

            <div className='kfh__candles kfh__candles--one'>
                <CandlePattern />
            </div>
            <div className='kfh__candles kfh__candles--two'>
                <CandlePattern />
            </div>
            <div className='kfh__trends'>
                <TrendLines />
            </div>

            <span className='kfh__shape kfh__shape--ring' />
            <span className='kfh__shape kfh__shape--diamond' />
            <span className='kfh__shape kfh__shape--triangle' />
            <span className='kfh__shape kfh__shape--hex' />

            {PARTICLES.map((particle, index) => (
                <span
                    key={index}
                    className='kfh__particle'
                    style={
                        {
                            '--kfh-left': particle.left,
                            '--kfh-top': particle.top,
                            '--kfh-delay': particle.delay,
                            '--kfh-duration': particle.duration,
                            '--kfh-size': particle.size,
                        } as React.CSSProperties
                    }
                />
            ))}
            <span className='kfh__reflection' />
        </div>

        <div className='kfh__content'>
            <div className='kfh__emblem-wrap'>
                <KhabibEmblem />
            </div>
            <div className='kfh__headline'>
                <span className='kfh__eyebrow'>
                    <i aria-hidden='true' />
                    KHABIB FX
                </span>
                <h2>
                    KHABIB FX <span>TRADING HUB</span>
                </h2>
                <p>Your gateway to smarter trading, real-time market insights and automated trading.</p>
            </div>
        </div>
    </section>
);

export default KhabibFxHero;
