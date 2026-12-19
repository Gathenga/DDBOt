import classNames from 'classnames';
import './contract-visual.scss';

type TContractVisualProps = {
    contract_type?: string;
    entry?: string | number;
    exit?: string | number;
    barrier?: string;
    is_open?: boolean;
    size?: 'sm' | 'md' | 'lg';
};

type TVisualKind = 'up' | 'down' | 'digits' | 'accumulator' | 'multiplier' | 'range' | 'neutral';

const parsePrice = (value?: string | number): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};

const classify = (code: string): TVisualKind => {
    if (code.startsWith('DIGIT')) return 'digits';
    if (code.startsWith('ACCU')) return 'accumulator';
    if (code.startsWith('MULT')) return 'multiplier';
    if (['EXPIRYRANGE', 'EXPIRYMISS', 'RANGE', 'UPORDOWN'].includes(code)) return 'range';
    if (
        ['PUT', 'PUTE', 'LOWER', 'RUNLOW', 'ASIAND', 'RESETPUT', 'TICKLOW'].some(item => code === item || code.startsWith(item))
    ) {
        return 'down';
    }
    if (
        ['CALL', 'CALLE', 'HIGHER', 'RUNHIGH', 'ASIANU', 'RESETCALL', 'TICKHIGH'].some(
            item => code === item || code.startsWith(item)
        )
    ) {
        return 'up';
    }
    if (code.startsWith('PUT')) return 'down';
    if (code.startsWith('CALL')) return 'up';
    return 'neutral';
};

const digitPalette = (code: string): { glyph: string; caption: string } => {
    if (code.includes('OVER')) return { glyph: '>', caption: 'OVER' };
    if (code.includes('UNDER')) return { glyph: '<', caption: 'UNDER' };
    if (code.includes('EVEN')) return { glyph: '2', caption: 'EVEN' };
    if (code.includes('ODD')) return { glyph: '1', caption: 'ODD' };
    if (code.includes('DIFF') || code.includes('DIFFER')) return { glyph: '≠', caption: 'DIFF' };
    if (code.includes('MATCH')) return { glyph: '=', caption: 'MATCH' };
    return { glyph: '0-9', caption: 'DIGIT' };
};

/**
 * A compact, meaningful market-style indicator for one contract.
 * For directional contracts it uses the real entry and exit spots when both
 * exist; otherwise it draws a contract-direction glyph, never invented prices.
 */
export const ContractVisual = ({
    contract_type = '',
    entry,
    exit,
    barrier,
    is_open = false,
    size = 'md',
}: TContractVisualProps) => {
    const code = String(contract_type || '').toUpperCase().replace(/[^A-Z0-9_]/g, '');
    const kind = classify(code);
    const entry_price = parsePrice(entry);
    const exit_price = parsePrice(exit);
    const has_real_path = kind !== 'digits' && !is_open && entry_price !== null && exit_price !== null;
    const actual_up = has_real_path ? exit_price! >= entry_price! : kind !== 'down';
    const visual_label =
        kind === 'digits'
            ? `${digitPalette(code).caption.toLowerCase()} digit contract`
            : kind === 'up'
              ? 'Rise / higher contract'
              : kind === 'down'
                ? 'Fall / lower contract'
                : kind === 'accumulator'
                  ? 'Accumulator contract'
                  : kind === 'multiplier'
                    ? 'Multiplier contract'
                    : kind === 'range'
                      ? 'Range contract'
                      : `${code || 'Trading'} contract`;

    let glyph: string | null = null;
    if (kind === 'digits') {
        const palette = digitPalette(code);
        const barrier_digit = String(barrier ?? '').replace(/[^0-9]/g, '').slice(-1);
        glyph = code.includes('OVER') || code.includes('UNDER') || code.includes('MATCH') || code.includes('DIFF')
            ? palette.glyph
            : palette.glyph;
        if (barrier_digit && ['>', '<', '=', '≠'].includes(palette.glyph)) {
            glyph = palette.glyph === '>' ? `${barrier_digit}<` : palette.glyph === '<' ? `>${barrier_digit}` : `${palette.glyph}${barrier_digit}`;
        }
    } else if (kind === 'accumulator') glyph = 'ACC';
    else if (kind === 'multiplier') glyph = '×';
    else if (kind === 'range') glyph = '↔';

    const direction_class = has_real_path ? (actual_up ? 'is-up' : 'is-down') : kind === 'up' ? 'is-up' : kind === 'down' ? 'is-down' : '';

    const digit_caption = kind === 'digits' ? digitPalette(code).caption : '';

    // Coordinates for the real entry -> exit path in a 40 x 32 view box.
    const entry_y = has_real_path ? 24 : 22;
    const exit_y = has_real_path ? (actual_up ? 8 : 24) : 8;
    const exit_x = 30;

    return (
        <span
            className={classNames('ct-visual', `ct-visual--${size}`, `ct-visual--${kind}`, direction_class)}
            role='img'
            aria-label={visual_label}
            title={visual_label}
            data-contract-kind={kind}
            data-testid='dt_contract_visual'
        >
            <svg viewBox='0 0 40 32' aria-hidden='true' focusable='false'>
                {kind === 'digits' || kind === 'multiplier' || kind === 'accumulator' || kind === 'range' ? (
                    <>
                        <rect x='4' y='4' width='32' height='24' rx='7' className='ct-visual__plate' />
                        <text x='20' y='21' textAnchor='middle' className='ct-visual__glyph'>
                            {glyph}
                        </text>
                    </>
                ) : has_real_path ? (
                    <>
                        <line x1='8' y1={entry_y} x2={exit_x} y2={exit_y} className='ct-visual__path' strokeWidth='2.6' strokeLinecap='round' />
                        <circle cx='8' cy={entry_y} r='3' className='ct-visual__dot ct-visual__dot--entry' />
                        <circle cx={exit_x} cy={exit_y} r='3' className='ct-visual__dot ct-visual__dot--exit' />
                        <path
                            d={`M ${exit_x - 4} ${actual_up ? exit_y - 4.5 : exit_y + 4.5} L ${exit_x + 3} ${exit_y} L ${exit_x - 4} ${actual_up ? exit_y + 4.5 : exit_y - 4.5}`}
                            className='ct-visual__arrow'
                        />
                    </>
                ) : (
                    <>
                        <line x1='20' y1='5' x2='20' y2='27' className='ct-visual__wick' strokeWidth='2' />
                        <rect x='14' y='12' width='12' height='13' rx='2.5' className='ct-visual__candle' />
                        {kind === 'down' ? (
                            <path d='M 9 9 L 15 15 M 15 15 L 10 15 M 15 15 L 15 10' className='ct-visual__direction' />
                        ) : (
                            <path d='M 9 23 L 15 17 M 15 17 L 15 22 M 15 17 L 10 17' className='ct-visual__direction' />
                        )}
                    </>
                )}
            </svg>
            {kind === 'digits' && <span className='ct-visual__caption'>{digit_caption}</span>}
            {kind !== 'digits' && kind !== 'up' && kind !== 'down' && kind !== 'neutral' && (
                <span className='ct-visual__caption'>{kind === 'accumulator' ? 'ACCU' : kind === 'multiplier' ? 'MULT' : 'RANGE'}</span>
            )}
        </span>
    );
};

export default ContractVisual;
