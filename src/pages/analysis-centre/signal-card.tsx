import { formatSignalDateTime, formatSignalTime, type TSignal } from './signal-engine';

type TSignalCardProps = {
    signal: TSignal;
    on_trade: (signal: TSignal) => void;
    show_actions?: boolean;
};

const SignalCard = ({ signal, on_trade, show_actions = true }: TSignalCardProps) => {
    const is_active = signal.status === 'active';
    const strength_class = signal.strength.toLowerCase().replace(/\s+/g, '-');
    const target = signal.prediction !== null ? `${signal.direction} ${signal.prediction}` : signal.direction;

    return (
        <article
            className={`ac-signal ac-signal--${signal.status} ac-signal--${strength_class}`}
            aria-label={`${signal.market_name} ${signal.contract_label} signal, ${signal.strength}`}
        >
            <header className='ac-signal__head'>
                <div className='ac-signal__market'>
                    <span className='ac-signal__eyebrow'>Deriv market</span>
                    <h3>{signal.market_name}</h3>
                    <div className='ac-signal__meta'>
                        <span>{signal.symbol}</span>
                        <span>{signal.market.replace(/_/g, ' ')}</span>
                    </div>
                </div>
                <div className='ac-signal__badges'>
                    <span className={`ac-signal__status ac-signal__status--${signal.status}`}>
                        {signal.status === 'active' ? '● LIVE' : signal.status.toUpperCase()}
                    </span>
                    <span className={`ac-signal__strength ac-signal__strength--${strength_class}`}>
                        {signal.strength}
                    </span>
                </div>
            </header>

            <div className='ac-signal__hero'>
                <div className='ac-signal__target'>
                    <span className='ac-signal__label'>Target digit / direction</span>
                    <strong>{target}</strong>
                    <span className='ac-signal__contract'>{signal.contract_type}</span>
                </div>
                <div className='ac-signal__duration'>
                    <span className='ac-signal__label'>Recommended duration</span>
                    <strong>
                        {signal.duration_ticks} tick{signal.duration_ticks === 1 ? '' : 's'}
                    </strong>
                    <span>{signal.duration_ticks !== 1 ? '5-tick momentum' : 'Single-tick settlement'}</span>
                </div>
                <div className='ac-signal__confidence'>
                    <span className='ac-signal__label'>Evidence confidence</span>
                    <strong>{signal.confidence}%</strong>
                    <span>not a win probability</span>
                </div>
            </div>

            <dl className='ac-signal__facts'>
                <div>
                    <dt>Entry digit / trigger</dt>
                    <dd>
                        {signal.entry_digit !== null && <strong>Entry digit {signal.entry_digit}. </strong>}
                        {signal.entry_condition}{' '}
                        <em>{signal.timing_type === 'immediate' ? 'Immediate entry.' : 'Trigger entry.'}</em>
                    </dd>
                </div>
                <div>
                    <dt>Exit / settlement</dt>
                    <dd>{signal.exit_condition}</dd>
                </div>
                <div>
                    <dt>Timing condition</dt>
                    <dd>{signal.timing_condition}</dd>
                </div>
                <div>
                    <dt>Duration basis</dt>
                    <dd>{signal.duration_basis}</dd>
                </div>
            </dl>

            <div className='ac-signal__stats'>
                <span>
                    Price <strong>{signal.last_price.toFixed(signal.decimals)}</strong>
                </span>
                <span>
                    Last digit <strong>{signal.last_digit ?? '—'}</strong>
                </span>
                <span>
                    Window <strong>{signal.window_size} ticks</strong>
                </span>
                <span>
                    Analyzed <strong>{signal.sample_size} ticks</strong>
                </span>
                <span>
                    Volatility{' '}
                    <strong>
                        {signal.volatility_level} ({signal.volatility.toFixed(4)}%)
                    </strong>
                </span>
                <span>
                    Momentum{' '}
                    <strong>
                        {signal.momentum >= 0 ? '+' : ''}
                        {signal.momentum.toFixed(4)}%
                    </strong>
                </span>
            </div>

            <details className='ac-signal__details'>
                <summary>Why this signal was generated</summary>
                <p>{signal.reason}</p>
                <ul className='ac-list'>
                    {signal.evidence.map(line => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
            </details>

            <div className='ac-signal__details-text'>
                <p>
                    <strong>Reason:</strong> {signal.reason}
                </p>
                <p>
                    <strong>Invalidates when:</strong> {signal.invalidation}
                </p>
                {signal.status_reason && (
                    <p>
                        <strong>Status:</strong> {signal.status_reason}
                    </p>
                )}
            </div>

            <footer className='ac-signal__foot'>
                <div className='ac-signal__times'>
                    <span>Generated {formatSignalTime(signal.generated_at)}</span>
                    <span>Expires {formatSignalDateTime(signal.expires_at)}</span>
                </div>
                {show_actions && (
                    <button
                        type='button'
                        className='ac-btn ac-btn--trade'
                        onClick={() => on_trade(signal)}
                        disabled={!is_active || signal.expires_at <= Date.now()}
                        title={
                            is_active
                                ? 'Inspect the signal bot configuration before trading'
                                : `This signal is ${signal.status}. It cannot be traded.`
                        }
                    >
                        LOAD BOT AND TRADE
                    </button>
                )}
            </footer>
        </article>
    );
};

export default SignalCard;
