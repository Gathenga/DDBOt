import React from 'react';
import { formatSignalDateTime, formatSignalTime, type TSignal } from './signal-engine';

type TSignalCardProps = {
    signal: TSignal;
    on_execute?: (signal: TSignal) => void;
    on_inspect?: (signal: TSignal) => void;
    is_executing?: boolean;
    show_actions?: boolean;
};

const SignalCard = ({ signal, on_execute, on_inspect, is_executing = false, show_actions = true }: TSignalCardProps) => {
    const is_live = signal.status === 'active' && signal.expires_at > Date.now();
    const strength_class = signal.strength.toLowerCase().replace(/\s+/g, '-');
    const can_execute = show_actions && !!on_execute;
    const target = signal.prediction !== null ? String(signal.prediction) : '—';

    const runExecute = () => {
        if (!can_execute) return;
        on_execute?.(signal);
    };

    const handleClick = (event: React.MouseEvent<HTMLElement>) => {
        const target_el = event.target as HTMLElement;
        if (target_el.closest('details, summary, button, a, input, select')) return;
        runExecute();
    };

    const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            runExecute();
        }
    };

    return (
        <article
            className={`ac-pcard ac-pcard--${signal.status} ac-pcard--${strength_class}${
                can_execute ? ' is-clickable' : ''
            }${is_executing ? ' is-executing' : ''}`}
            role={can_execute ? 'button' : undefined}
            tabIndex={can_execute ? 0 : undefined}
            aria-label={`${signal.market_name} ${signal.contract_label} signal, ${signal.direction}, ${signal.strength}. ${
                can_execute ? 'Press Enter to open the trade configuration.' : ''
            }`}
            onClick={handleClick}
            onKeyDown={handleKeyDown}
        >
            <header className='ac-pcard__top'>
                <div className='ac-pcard__market'>
                    <h3>{signal.market_name}</h3>
                    <span className='ac-pcard__symbol'>{signal.symbol}</span>
                </div>
                <div className='ac-pcard__badges'>
                    <span className={`ac-pcard__status is-${signal.status}`}>
                        {is_live ? '● LIVE' : signal.status.toUpperCase()}
                    </span>
                    <span className={`ac-pcard__strength is-${strength_class}`}>{signal.strength}</span>
                </div>
            </header>

            <div className='ac-pcard__grid'>
                <div className='ac-pcard__cell is-contract'>
                    <span>Contract</span>
                    <strong>{signal.contract_label}</strong>
                    <em>{signal.contract_type}</em>
                </div>
                <div className='ac-pcard__cell is-direction'>
                    <span>Direction</span>
                    <strong>{signal.direction}</strong>
                </div>
                <div className='ac-pcard__cell is-target'>
                    <span>Target digit / barrier</span>
                    <strong>{target}</strong>
                </div>
                <div className='ac-pcard__cell is-ticks'>
                    <span>Recommended ticks</span>
                    <strong>{signal.duration_ticks}</strong>
                </div>
            </div>

            <div className='ac-pcard__meta'>
                <span>
                    Evidence confidence <strong>{signal.confidence}%</strong>
                </span>
                <span>Expires {formatSignalTime(signal.expires_at)}</span>
            </div>

            {can_execute && (
                <div className='ac-pcard__cta-row'>
                    <span className='ac-pcard__hint'>
                        {is_executing
                            ? 'This signal bot is running…'
                            : is_live
                              ? 'Click the card to configure and start the bot'
                              : 'Signal is no longer live'}
                    </span>
                </div>
            )}

            {show_actions && on_inspect && (
                <button
                    type='button'
                    className='ac-pcard__inspect'
                    data-no-execute
                    onClick={event => {
                        event.stopPropagation();
                        on_inspect(signal);
                    }}
                >
                    Inspect signal &amp; bot XML
                </button>
            )}

            <details className='ac-pcard__details' data-no-execute>
                <summary>Signal details</summary>
                <dl className='ac-pcard__facts'>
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
                    <div>
                        <dt>Last price / digit</dt>
                        <dd>
                            {signal.last_price.toFixed(signal.decimals)} / {signal.last_digit ?? '—'}
                        </dd>
                    </div>
                    <div>
                        <dt>Sample / window</dt>
                        <dd>
                            {signal.sample_size} analysed of {signal.window_size} ticks
                        </dd>
                    </div>
                    <div>
                        <dt>Volatility / momentum</dt>
                        <dd>
                            {signal.volatility_level} ({signal.volatility.toFixed(4)}%) /{' '}
                            {signal.momentum >= 0 ? '+' : ''}
                            {signal.momentum.toFixed(4)}%
                        </dd>
                    </div>
                    <div>
                        <dt>Generated / expires</dt>
                        <dd>
                            {formatSignalTime(signal.generated_at)} / {formatSignalDateTime(signal.expires_at)}
                        </dd>
                    </div>
                </dl>
                <p className='ac-pcard__reason'>
                    <strong>Why:</strong> {signal.reason}
                </p>
                <ul className='ac-list'>
                    {signal.evidence.map(line => (
                        <li key={line}>{line}</li>
                    ))}
                </ul>
                <p className='ac-pcard__reason'>
                    <strong>Invalidates when:</strong> {signal.invalidation}
                </p>
                {signal.status_reason && (
                    <p className='ac-pcard__reason'>
                        <strong>Status:</strong> {signal.status_reason}
                    </p>
                )}
            </details>
        </article>
    );
};

export default SignalCard;
