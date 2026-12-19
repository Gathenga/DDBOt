import classNames from 'classnames';
import './currency-flag.scss';

type TCurrencyFlagProps = {
    code: string;
    className?: string;
    title?: string;
};

const USD = (
    <>
        <rect width='24' height='16' fill='#ffffff' />
        {[0, 2.46, 4.92, 7.38, 9.84, 12.3, 14.76].map(y => (
            <rect key={y} x='0' y={y} width='24' height='1.23' fill='#b22234' />
        ))}
        <rect width='10' height='8.62' fill='#3c3b6e' />
        {[1.6, 3.4, 5.2, 7, 8.8].map(x =>
            [1.1, 2.9, 4.7, 6.5, 8.3].map(y => <circle key={`${x}-${y}`} cx={x - 0.6} cy={y - 0.5} r='0.42' fill='#ffffff' />)
        )}
    </>
);

const GBP = (
    <>
        <rect width='24' height='16' fill='#012169' />
        <path d='M0 0 L24 16 M24 0 L0 16' stroke='#ffffff' strokeWidth='3.4' />
        <path d='M0 0 L24 16 M24 0 L0 16' stroke='#c8102e' strokeWidth='1.4' />
        <path d='M12 0 V16 M0 8 H24' stroke='#ffffff' strokeWidth='5.4' />
        <path d='M12 0 V16 M0 8 H24' stroke='#c8102e' strokeWidth='3' />
    </>
);

const KES = (
    <>
        <rect width='24' height='16' fill='#000000' />
        <rect y='4.8' width='24' height='0.8' fill='#ffffff' />
        <rect y='5.6' width='24' height='4.8' fill='#bb0000' />
        <rect y='10.4' width='24' height='0.8' fill='#ffffff' />
        <rect y='11.2' width='24' height='4.8' fill='#006600' />
        <path d='M5.6 4.2 L18.4 11.8 M18.4 4.2 L5.6 11.8' stroke='#ffffff' strokeWidth='1' strokeLinecap='round' />
        <ellipse cx='12' cy='8' rx='2.3' ry='3.6' fill='#bb0000' stroke='#ffffff' strokeWidth='0.7' />
        <path d='M12 4.9 V11.1' stroke='#ffffff' strokeWidth='0.7' />
    </>
);

const EU_STARS = Array.from({ length: 12 }, (_, index) => {
    const angle = (index * Math.PI) / 6;
    return { x: 12 + Math.sin(angle) * 4.7, y: 8 - Math.cos(angle) * 4.7 };
});

const EUR = (
    <>
        <rect width='24' height='16' fill='#003399' />
        {EU_STARS.map((star, index) => (
            <circle key={index} cx={star.x} cy={star.y} r='0.78' fill='#ffcc00' />
        ))}
    </>
);

const USDT = (
    <>
        <rect width='24' height='16' rx='3' fill='#26a17b' />
        <ellipse cx='12' cy='4.8' rx='6' ry='1.9' fill='#ffffff' />
        <ellipse cx='12' cy='4.8' rx='3.9' ry='1' fill='#26a17b' />
        <path d='M12 4.8V13.2' stroke='#ffffff' strokeWidth='1.8' strokeLinecap='round' />
        <path d='M8.2 7.4c.9.5 2.2.8 3.8.8s2.9-.3 3.8-.8' fill='none' stroke='#ffffff' strokeWidth='1.2' strokeLinecap='round' />
    </>
);

/** Inline SVG flags and the Tether icon: emoji flags show as letters on some systems. */
const CurrencyFlag = ({ code, className, title }: TCurrencyFlagProps) => {
    const upper = String(code || '').toUpperCase();
    const shape =
        upper === 'USD' ? USD : upper === 'GBP' ? GBP : upper === 'KES' ? KES : upper === 'EUR' ? EUR : upper === 'USDT' ? USDT : null;
    if (!shape) return null;
    const label = title ?? (upper === 'USDT' ? 'Tether (USDT) icon' : `${upper} flag`);

    return (
        <svg
            className={classNames('currency-flag', `currency-flag--${upper.toLowerCase()}`, className)}
            viewBox='0 0 24 16'
            role='img'
            aria-label={label}
            focusable='false'
            preserveAspectRatio='xMidYMid slice'
        >
            <title>{label}</title>
            {shape}
        </svg>
    );
};

export default CurrencyFlag;
