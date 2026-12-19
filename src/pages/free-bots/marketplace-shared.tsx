import classNames from 'classnames';
import type { MarketplaceBot } from './marketplace-api';
import { MarketplaceBotDetail } from './marketplace-api';

export const formatMarketplaceDate = (timestamp?: number): string => {
    if (!timestamp) return '—';
    try {
        return new Date(timestamp).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
    } catch {
        return '—';
    }
};

export const formatCount = (value: number): string => {
    const number = Number(value) || 0;
    if (number >= 1000000) return `${(number / 1000000).toFixed(1)}M`;
    if (number >= 1000) return `${(number / 1000).toFixed(1)}k`;
    return String(number);
};

export const CATEGORY_GLYPH: Record<string, string> = {
    'Digit Over/Under Bots': 'O/U',
    'Even/Odd Bots': 'E/O',
    'Rise/Fall Bots': 'R/F',
    'Higher/Lower Bots': 'H/L',
    'Matches/Differs Bots': 'M/D',
    'Only Ups/Only Downs': '↑↓',
    'Martingale Bots': 'MG',
    'Scalping Bots': 'SC',
    'Volatility Index Bots': 'VI',
    'Crash/Boom Bots': 'C/B',
    'Range Breakout Bots': 'RB',
    'AI Trading Strategies': 'AI',
    'Beginner Bots': 'BG',
    'Advanced Bots': 'AD',
    'Custom Strategies': 'CS',
};

export const DEFAULT_MARKETS = [
    'Volatility Indices',
    '1s Volatility Indices',
    'Crash/Boom Indices',
    'Step Indices',
    'Jump Indices',
    'Range Break Indices',
    'Forex',
    'Commodities',
    'Stock Indices',
    'Cryptocurrencies',
];

export const DEFAULT_CONTRACT_TYPES = [
    'Rise/Fall',
    'Higher/Lower',
    'Digits Over/Under',
    'Digits Even/Odd',
    'Digits Matches/Differs',
    'Only Ups/Only Downs',
    'Accumulators',
    'Multipliers',
    'Touch/No Touch',
    'In/Out',
    'Asian Up/Down',
];

export const errorMessage = (error: unknown): string =>
    error instanceof Error && error.message ? error.message : 'Something went wrong. Try again.';

export const Stars = ({
    value,
    onChange,
    size = 'md',
    label,
}: {
    value: number;
    onChange?: (value: number) => void;
    size?: 'sm' | 'md' | 'lg';
    label?: string;
}) => {
    const rounded = Math.round(Number(value) || 0);
    return (
        <span className={classNames('mk-stars', `mk-stars--${size}`)} aria-label={label || `${Number(value || 0).toFixed(1)} out of 5 stars`}>
            {[1, 2, 3, 4, 5].map(star => {
                const filled = star <= rounded;
                if (!onChange) {
                    return (
                        <span key={star} className={classNames('mk-stars__star', { 'is-filled': filled })} aria-hidden='true'>
                            ★
                        </span>
                    );
                }
                return (
                    <button
                        key={star}
                        type='button'
                        className={classNames('mk-stars__star mk-stars__button', { 'is-filled': filled })}
                        onClick={() => onChange(star)}
                        aria-label={`Rate ${star} out of 5`}
                        aria-pressed={filled}
                    >
                        ★
                    </button>
                );
            })}
        </span>
    );
};

export const BotThumbnail = ({ bot, compact = false }: { bot: MarketplaceBot; compact?: boolean }) => {
    if (bot.thumbnail) {
        return (
            <div className={classNames('mk-thumb', { 'mk-thumb--compact': compact })}>
                <img src={bot.thumbnail} alt={`${bot.name} preview`} loading='lazy' />
            </div>
        );
    }
    const glyph = CATEGORY_GLYPH[bot.category] || 'BOT';
    return (
        <div
            className={classNames('mk-thumb mk-thumb--generated', { 'mk-thumb--compact': compact })}
            data-risk={bot.risk}
            aria-hidden='true'
        >
            <span className='mk-thumb__grid' />
            <span className='mk-thumb__glyph'>{glyph}</span>
            <span className='mk-thumb__candles'>
                <i />
                <i />
                <i />
                <i />
                <i />
            </span>
            <span className='mk-thumb__name'>{bot.name.slice(0, 28)}</span>
        </div>
    );
};

type TBotCardProps = {
    bot: MarketplaceBot;
    busy?: string;
    onDetails: (bot: MarketplaceBot) => void;
    onDownload: (bot: MarketplaceBot) => void;
    onAdd: (bot: MarketplaceBot) => void;
    onImport: (bot: MarketplaceBot) => void;
    onFavourite: (bot: MarketplaceBot) => void;
    onCreator?: (loginid: string) => void;
    showManage?: boolean;
    onEdit?: (bot: MarketplaceBot) => void;
    onNewVersion?: (bot: MarketplaceBot) => void;
    onUnpublish?: (bot: MarketplaceBot) => void;
    onPublish?: (bot: MarketplaceBot) => void;
    onDelete?: (bot: MarketplaceBot) => void;
};

export const BotCard = ({
    bot,
    busy,
    onDetails,
    onDownload,
    onAdd,
    onImport,
    onFavourite,
    onCreator,
    showManage,
    onEdit,
    onNewVersion,
    onUnpublish,
    onPublish,
    onDelete,
}: TBotCardProps) => {
    const paid = bot.price_type === 'paid';
    const isBusy = busy === bot.id;
    return (
        <article className={classNames('mk-card', { 'mk-card--paid': paid })} data-testid={`mk-card-${bot.id}`}>
            <div className='mk-card__media'>
                <BotThumbnail bot={bot} />
                <div className='mk-card__badges'>
                    <span className={classNames('mk-badge', `mk-badge--risk-${bot.risk.toLowerCase()}`)}>{bot.risk} risk</span>
                    <span className={classNames('mk-badge', paid ? 'mk-badge--paid' : 'mk-badge--free')}>
                        {paid ? `Paid · $${Number(bot.price).toFixed(2)}` : 'Free'}
                    </span>
                </div>
                <button
                    type='button'
                    className={classNames('mk-card__fav', { 'is-active': bot.is_favourite })}
                    aria-label={bot.is_favourite ? `Remove ${bot.name} from favourites` : `Add ${bot.name} to favourites`}
                    aria-pressed={bot.is_favourite}
                    onClick={() => onFavourite(bot)}
                    title={bot.is_favourite ? 'Remove from favourites' : 'Add to favourites'}
                >
                    {bot.is_favourite ? '★' : '☆'}
                </button>
            </div>
            <div className='mk-card__body'>
                <div className='mk-card__topline'>
                    <span className='mk-card__category'>{bot.category}</span>
                    <span className='mk-card__version'>v{bot.version}</span>
                </div>
                <h3 className='mk-card__title'>{bot.name}</h3>
                <p className='mk-card__description'>{bot.description}</p>
                <div className='mk-card__creator'>
                    <button type='button' className='mk-card__creator-btn' onClick={() => onCreator?.(bot.creator.loginid)}>
                        <span className='mk-avatar' aria-hidden='true'>
                            {(bot.creator.username || 'D').slice(0, 1).toUpperCase()}
                        </span>
                        <span>{bot.creator.username}</span>
                        {bot.creator.verified && (
                            <span className='mk-verified' title='Verified creator'>
                                ✓ Verified
                            </span>
                        )}
                    </button>
                    <span className='mk-card__rating'>
                        <Stars value={bot.rating} size='sm' />
                        <span>
                            {bot.rating_count ? `${bot.rating.toFixed(1)} (${bot.rating_count})` : 'No ratings'}
                        </span>
                    </span>
                </div>
                <dl className='mk-card__meta'>
                    <div>
                        <dt>Downloads</dt>
                        <dd>{formatCount(bot.downloads)}</dd>
                    </div>
                    <div>
                        <dt>Reviews</dt>
                        <dd>{bot.review_count}</dd>
                    </div>
                    <div>
                        <dt>Last updated</dt>
                        <dd>{formatMarketplaceDate(bot.updated_at)}</dd>
                    </div>
                    <div>
                        <dt>Blocks</dt>
                        <dd>{bot.block_count || '—'}</dd>
                    </div>
                </dl>
                <div className='mk-card__tags'>
                    {bot.markets.slice(0, 3).map(market => (
                        <span key={market} className='mk-tag mk-tag--market'>
                            {market}
                        </span>
                    ))}
                    {bot.contract_types.slice(0, 3).map(type => (
                        <span key={type} className='mk-tag mk-tag--contract'>
                            {type}
                        </span>
                    ))}
                    {(bot.markets.length > 3 || bot.contract_types.length > 3) && (
                        <span className='mk-tag'>+{Math.max(0, bot.markets.length - 3) + Math.max(0, bot.contract_types.length - 3)} more</span>
                    )}
                </div>
                {bot.status !== 'published' && showManage && (
                    <p className='mk-card__status'>Status: {bot.status}</p>
                )}
                {paid && (
                    <p className='mk-card__paid-note'>Payments are not enabled. This bot cannot be downloaded or imported yet.</p>
                )}
                <div className='mk-card__actions'>
                    <button type='button' className='mk-btn mk-btn--primary' onClick={() => onDetails(bot)}>
                        View Details
                    </button>
                    <button
                        type='button'
                        className='mk-btn'
                        onClick={() => onDownload(bot)}
                        disabled={paid || isBusy}
                        title={paid ? 'Payments are not enabled' : 'Download the XML file'}
                    >
                        Download
                    </button>
                    <button
                        type='button'
                        className='mk-btn'
                        onClick={() => onAdd(bot)}
                        disabled={paid || isBusy || bot.in_library}
                        title={bot.in_library ? 'Already in your library' : 'Add to your library'}
                    >
                        {bot.in_library ? 'In Library' : 'Add to Library'}
                    </button>
                    <button
                        type='button'
                        className='mk-btn mk-btn--accent'
                        onClick={() => onImport(bot)}
                        disabled={paid || isBusy}
                        title={paid ? 'Payments are not enabled' : 'Load this bot into the Bot Builder without starting it'}
                    >
                        {isBusy ? 'Working…' : 'Import into Bot Builder'}
                    </button>
                </div>
                {showManage && (
                    <div className='mk-card__manage'>
                        <button type='button' className='mk-link' onClick={() => onEdit?.(bot)}>
                            Edit details
                        </button>
                        <button type='button' className='mk-link' onClick={() => onNewVersion?.(bot)}>
                            Upload new version
                        </button>
                        {bot.status === 'published' ? (
                            <button type='button' className='mk-link' onClick={() => onUnpublish?.(bot)}>
                                Unpublish
                            </button>
                        ) : (
                            <button type='button' className='mk-link' onClick={() => onPublish?.(bot)}>
                                Publish
                            </button>
                        )}
                        <button type='button' className='mk-link mk-link--danger' onClick={() => onDelete?.(bot)}>
                            Delete
                        </button>
                    </div>
                )}
            </div>
        </article>
    );
};

export type TXmlPreviewValidation = {
    ok: boolean;
    errors: string[];
    warnings: string[];
    file_name: string;
    file_size: number;
    bot_name: string;
    block_count: number;
    top_level_blocks?: number;
    contract_types: string[];
    supported_blocks: string[];
    unsupported_blocks: string[];
    is_dbot?: boolean;
    is_collection?: boolean;
    has_remote_loader?: boolean;
    compatibility?: 'fully_compatible' | 'partially_compatible' | 'unsupported' | string;
};

export const compatibilityLabel = (validation: TXmlPreviewValidation): { label: string; tone: 'ok' | 'warn' | 'error' } => {
    if (!validation.ok) return { label: 'Unsupported', tone: 'error' };
    if (validation.unsupported_blocks?.length) return { label: 'Unsupported blocks', tone: 'error' };
    if (validation.compatibility === 'partially_compatible' || validation.warnings?.length) {
        return { label: 'Partially compatible', tone: 'warn' };
    }
    return { label: 'Fully compatible', tone: 'ok' };
};

export const XmlPreview = ({
    validation,
    source,
}: {
    validation: TXmlPreviewValidation;
    source?: string;
}) => {
    const status = compatibilityLabel(validation);
    return (
        <div className='mk-xml-preview' data-testid='mk-xml-preview'>
            <div className='mk-xml-preview__head'>
                <div>
                    <h4>{validation.bot_name}</h4>
                    <span>
                        {validation.file_name} · {formatCount(validation.file_size)} bytes{source ? ` · ${source}` : ''}
                    </span>
                </div>
                <span className={classNames('mk-badge', `mk-badge--${status.tone}`)}>{status.label}</span>
            </div>
            <dl className='mk-xml-preview__facts'>
                <div>
                    <dt>Blocks</dt>
                    <dd>{validation.block_count}</dd>
                </div>
                <div>
                    <dt>Supported blocks</dt>
                    <dd>{validation.supported_blocks?.length ?? '—'}</dd>
                </div>
                <div>
                    <dt>Unsupported blocks</dt>
                    <dd>{validation.unsupported_blocks?.length ?? 0}</dd>
                </div>
                <div>
                    <dt>Contract types</dt>
                    <dd>{validation.contract_types?.join(', ') || 'Not detected'}</dd>
                </div>
            </dl>
            {!!validation.unsupported_blocks?.length && (
                <div className='mk-alert mk-alert--error'>
                    Unsupported blocks: {validation.unsupported_blocks.join(', ')}. This file cannot be loaded without removing
                    those blocks first.
                </div>
            )}
            {validation.errors?.map(message => (
                <div key={message} className='mk-alert mk-alert--error' role='alert'>
                    {message}
                </div>
            ))}
            {validation.warnings?.map(message => (
                <div key={message} className='mk-alert mk-alert--warn'>
                    {message}
                </div>
            ))}
            <p className='mk-xml-preview__note'>
                The file is checked before loading. Importing never starts a bot. You can inspect the bot in the Bot Builder
                after it loads.
            </p>
        </div>
    );
};

/** Merge a detail response back into a bot card list entry. */
export const detailToBot = (detail: MarketplaceBotDetail): MarketplaceBot => detail;
