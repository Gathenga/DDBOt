import { useCallback, useEffect, useMemo, useState } from 'react';
import classNames from 'classnames';
import { observer } from 'mobx-react-lite';
import { botNotification } from '@/components/bot-notification/bot-notification';
import { useStore } from '@/hooks/useStore';
import { loadXmlIntoBotBuilder } from '@/pages/bot-builder/load-xml-bot';
import { startDerivOAuthLogin } from '@/utils/deriv-oauth';
import {
    isMarketplaceSignedIn,
    MarketplaceBot,
    MarketplaceBotDetail,
    MarketplaceComment,
    marketplaceFetchXml,
    MarketplaceMeta,
    marketplaceRequest,
    MarketplaceReview,
    saveXmlFile,
} from './marketplace-api';
import {
    BotCard,
    BotThumbnail,
    DEFAULT_CONTRACT_TYPES,
    DEFAULT_MARKETS,
    errorMessage,
    formatCount,
    formatMarketplaceDate,
    Stars,
} from './marketplace-shared';

type TView = 'home' | 'detail' | 'creator' | 'moderation';
type TMessage = { tone: 'ok' | 'error' | 'info'; text: string } | null;
type TSort = 'newest' | 'downloads' | 'rating' | 'trending' | 'oldest';

type TCreator = {
    loginid: string;
    username: string;
    bio: string;
    verified: boolean;
    bot_count: number;
    downloads: number;
    follower_count: number;
    is_following: boolean;
};

type TCreatorDetail = {
    creator: { loginid: string; username: string; bio: string; verified: boolean; created_at: number };
    bots: MarketplaceBot[];
    follower_count: number;
    following_count: number;
    is_following: boolean;
    is_self: boolean;
    totals: { bots: number; downloads: number };
};

type TReport = {
    id: string;
    bot_id: string;
    bot_name: string;
    owner_loginid: string;
    bot_status: string;
    reporter_username: string;
    user_loginid: string;
    reason: string;
    details: string;
    status: string;
    created_at: number;
};

const SORT_LABELS: Record<TSort, string> = {
    newest: 'Newest',
    downloads: 'Most downloaded',
    rating: 'Highest rated',
    trending: 'Trending',
    oldest: 'Oldest',
};

const MarketplacePanel = observer(() => {
    const store = useStore();
    const { client, dashboard, run_panel } = store ?? {};
    const [bots, setBots] = useState<MarketplaceBot[]>([]);
    const [creators, setCreators] = useState<TCreator[]>([]);
    const [meta, setMeta] = useState<MarketplaceMeta | null>(null);
    const [loading, setLoading] = useState(true);
    const [backend_error, setBackendError] = useState('');
    const [message, setMessage] = useState<TMessage>(null);
    const [busy, setBusy] = useState('');
    const [view, setView] = useState<TView>('home');
    const [detail, setDetail] = useState<MarketplaceBotDetail | null>(null);
    const [detail_loading, setDetailLoading] = useState(false);
    const [creator_detail, setCreatorDetail] = useState<TCreatorDetail | null>(null);
    const [me, setMe] = useState<{ loginid: string; is_admin: boolean } | null>(null);
    const [reports, setReports] = useState<TReport[]>([]);

    // Filters
    const [query, setQuery] = useState('');
    const [category, setCategory] = useState('All');
    const [market, setMarket] = useState('All');
    const [contract_type, setContractType] = useState('All');
    const [risk, setRisk] = useState('All');
    const [min_rating, setMinRating] = useState('0');
    const [price, setPrice] = useState('All');
    const [sort, setSort] = useState<TSort>('newest');

    // Detail interaction
    const [review_rating, setReviewRating] = useState(0);
    const [review_body, setReviewBody] = useState('');
    const [comment_body, setCommentBody] = useState('');
    const [show_report, setShowReport] = useState(false);
    const [report_reason, setReportReason] = useState('');
    const [report_details, setReportDetails] = useState('');
    const [detail_tab, setDetailTab] = useState<'overview' | 'reviews' | 'discussion' | 'versions'>('overview');

    const signed_in = Boolean(client?.is_logged_in || isMarketplaceSignedIn());

    const notify = (text: string, tone: TMessage extends infer T ? (T extends { tone: infer U } ? U : never) : never = 'ok') => {
        setMessage({ tone, text });
        if (tone === 'error') botNotification(text, undefined, { type: 'error', autoClose: 5000 });
    };

    const loadBots = useCallback(async () => {
        setLoading(true);
        setBackendError('');
        try {
            const [bots_response, creators_response] = await Promise.all([
                marketplaceRequest<{ bots: MarketplaceBot[] }>('bots'),
                marketplaceRequest<{ creators: TCreator[] }>('creators'),
            ]);
            setBots(bots_response.bots);
            setCreators(creators_response.creators);
        } catch (error) {
            setBackendError(errorMessage(error));
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        loadBots();
        marketplaceRequest<MarketplaceMeta>('meta')
            .then(setMeta)
            .catch(() => undefined);
    }, [loadBots]);

    useEffect(() => {
        if (!signed_in) {
            setMe(null);
            return;
        }
        marketplaceRequest<{ profile: { loginid: string }; is_admin: boolean }>('me')
            .then(response => setMe({ loginid: response.profile.loginid, is_admin: response.is_admin }))
            .catch(() => setMe(null));
    }, [signed_in]);

    const all_markets = useMemo(
        () => Array.from(new Set([...DEFAULT_MARKETS, ...bots.flatMap(bot => bot.markets)])).sort((a, b) => a.localeCompare(b)),
        [bots]
    );
    const all_contract_types = useMemo(
        () =>
            Array.from(new Set([...DEFAULT_CONTRACT_TYPES, ...bots.flatMap(bot => bot.contract_types)])).sort((a, b) =>
                a.localeCompare(b)
            ),
        [bots]
    );
    const categories = useMemo(() => ['All', ...(meta?.categories ?? Array.from(new Set(bots.map(bot => bot.category))))], [meta, bots]);

    const is_filtering =
        query.trim() !== '' || category !== 'All' || market !== 'All' || contract_type !== 'All' || risk !== 'All' || min_rating !== '0' || price !== 'All' || sort !== 'newest';

    const filtered = useMemo(() => {
        const text = query.trim().toLowerCase();
        const list = bots.filter(bot => {
            if (category !== 'All' && bot.category !== category) return false;
            if (market !== 'All' && !bot.markets.some(item => item.toLowerCase() === market.toLowerCase())) return false;
            if (contract_type !== 'All' && !bot.contract_types.some(item => item.toLowerCase().includes(contract_type.toLowerCase()))) return false;
            if (risk !== 'All' && bot.risk !== risk) return false;
            if (price !== 'All' && bot.price_type !== price) return false;
            if (Number(min_rating) > 0 && bot.rating < Number(min_rating)) return false;
            if (!text) return true;
            return [bot.name, bot.description, bot.category, bot.creator.username, ...bot.markets, ...bot.contract_types]
                .join(' ')
                .toLowerCase()
                .includes(text);
        });
        return [...list].sort((a, b) => {
            if (sort === 'downloads') return b.downloads - a.downloads || b.updated_at - a.updated_at;
            if (sort === 'rating') return b.rating - a.rating || b.rating_count - a.rating_count || b.downloads - a.downloads;
            if (sort === 'trending') return b.trending_score - a.trending_score || b.updated_at - a.updated_at;
            if (sort === 'oldest') return a.published_at - b.published_at;
            return b.updated_at - a.updated_at;
        });
    }, [bots, query, category, market, contract_type, risk, min_rating, price, sort]);

    const toggleFavouriteLocal = (bot_id: string, favourite: boolean) => {
        setBots(prev => prev.map(bot => (bot.id === bot_id ? { ...bot, is_favourite: favourite } : bot)));
        setDetail(prev => (prev && prev.id === bot_id ? { ...prev, is_favourite: favourite } : prev));
    };
    const markInLibraryLocal = (bot_id: string) => {
        setBots(prev => prev.map(bot => (bot.id === bot_id ? { ...bot, in_library: true } : bot)));
        setDetail(prev => (prev && prev.id === bot_id ? { ...prev, in_library: true } : prev));
    };
    const updateBotLocal = (updated: MarketplaceBot) => {
        setBots(prev => prev.map(bot => (bot.id === updated.id ? { ...bot, ...updated } : bot)));
        setDetail(prev => (prev && prev.id === updated.id ? { ...prev, ...updated } : prev));
    };

    const requireSignIn = (): boolean => {
        if (signed_in && isMarketplaceSignedIn()) return true;
        notify('Sign in with Deriv first. Use the Sign in button in this message or the account menu.', 'info');
        return false;
    };

    const handleSignIn = async () => {
        try {
            await startDerivOAuthLogin({});
        } catch (error) {
            notify(errorMessage(error), 'error');
        }
    };

    const downloadBot = async (bot: MarketplaceBot) => {
        if (bot.price_type === 'paid') {
            notify('This bot is marked as paid. Payments are not enabled yet, so it cannot be downloaded.', 'info');
            return;
        }
        setBusy(bot.id);
        try {
            const xml = await marketplaceFetchXml(bot.id, true);
            saveXmlFile(bot.file_name || `${bot.name}.xml`, xml);
            notify(`Downloaded "${bot.name}". The XML file is saved.`, 'ok');
            loadBots();
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const addToLibrary = async (bot: MarketplaceBot) => {
        if (!requireSignIn()) return;
        if (bot.price_type === 'paid') {
            notify('Paid bots cannot be added until payments are enabled.', 'info');
            return;
        }
        setBusy(bot.id);
        try {
            const response = await marketplaceRequest<{ message: string }>('library', { method: 'POST', body: { bot_id: bot.id } });
            markInLibraryLocal(bot.id);
            notify(response.message || `Saved "${bot.name}" to My Bot Library.`, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const importBot = async (bot: MarketplaceBot) => {
        if (bot.price_type === 'paid') {
            notify('Paid bots cannot be imported until payments are enabled.', 'info');
            return;
        }
        if (run_panel?.is_running) {
            notify('Stop the running bot before you import another bot.', 'error');
            return;
        }
        setBusy(bot.id);
        try {
            const xml = await marketplaceFetchXml(bot.id, true);
            const result = await loadXmlIntoBotBuilder({ xml, file_name: bot.file_name, display_name: bot.name });
            if (!result.ok) {
                notify(result.error, 'error');
                return;
            }
            dashboard?.setActiveTab(1);
            if (window.location.hash !== '#bot_builder') window.location.hash = '#bot_builder';
            const text = `Loaded "${bot.name}" in the Bot Builder. It has not started.`;
            notify(text, 'ok');
            botNotification(text, undefined, { type: 'success', autoClose: 4000 });
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const favouriteBot = async (bot: MarketplaceBot) => {
        if (!requireSignIn()) return;
        setBusy(bot.id);
        const next = !bot.is_favourite;
        try {
            await marketplaceRequest<{ favourite: boolean }>(`bots/${encodeURIComponent(bot.id)}/favourite`, {
                method: 'POST',
                body: { favourite: next },
            });
            toggleFavouriteLocal(bot.id, next);
            setDetail(prev => (prev && prev.id === bot.id ? { ...prev, is_favourite: next } : prev));
            notify(next ? `Added "${bot.name}" to favourites.` : `Removed "${bot.name}" from favourites.`, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const openDetail = async (bot: MarketplaceBot) => {
        setView('detail');
        setDetail(null);
        setDetailLoading(true);
        setDetailTab('overview');
        setShowReport(false);
        setReviewRating(0);
        setReviewBody('');
        setCommentBody('');
        setMessage(null);
        try {
            const response = await marketplaceRequest<{ bot: MarketplaceBotDetail }>(`bots/${encodeURIComponent(bot.id)}`);
            setDetail(response.bot);
            setReviewRating(Number(response.bot.my_rating) || 0);
            setReviewBody(response.bot.my_review?.body || '');
            updateBotLocal(response.bot);
        } catch (error) {
            notify(errorMessage(error), 'error');
            setView('home');
        } finally {
            setDetailLoading(false);
        }
    };

    const refreshDetail = async (bot_id: string) => {
        const response = await marketplaceRequest<{ bot: MarketplaceBotDetail }>(`bots/${encodeURIComponent(bot_id)}`);
        setDetail(response.bot);
        updateBotLocal(response.bot);
    };

    const submitReview = async () => {
        if (!detail) return;
        if (!requireSignIn()) return;
        setBusy('review');
        try {
            const response = await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>(
                `bots/${encodeURIComponent(detail.id)}/reviews`,
                { method: 'POST', body: { rating: review_rating, body: review_body } }
            );
            setDetail(response.bot);
            updateBotLocal(response.bot);
            notify(response.message, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const submitComment = async () => {
        if (!detail) return;
        if (!requireSignIn()) return;
        setBusy('comment');
        try {
            const response = await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>(
                `bots/${encodeURIComponent(detail.id)}/comments`,
                { method: 'POST', body: { body: comment_body } }
            );
            setDetail(response.bot);
            setCommentBody('');
            notify(response.message, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const deleteComment = async (comment: MarketplaceComment) => {
        if (!detail) return;
        setBusy(comment.id);
        try {
            const response = await marketplaceRequest<{ bot: MarketplaceBotDetail; message: string }>(
                `bots/${encodeURIComponent(detail.id)}/comments/${encodeURIComponent(comment.id)}`,
                { method: 'DELETE' }
            );
            setDetail(response.bot);
            notify(response.message, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const submitReport = async () => {
        if (!detail) return;
        if (!requireSignIn()) return;
        setBusy('report');
        try {
            const response = await marketplaceRequest<{ message: string }>(
                `bots/${encodeURIComponent(detail.id)}/reports`,
                { method: 'POST', body: { reason: report_reason, details: report_details } }
            );
            setShowReport(false);
            setReportReason('');
            setReportDetails('');
            notify(response.message, 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const toggleFollow = async (creator_loginid: string, currently_following: boolean) => {
        if (!requireSignIn()) return;
        setBusy(`follow-${creator_loginid}`);
        try {
            const response = await marketplaceRequest<{ following: boolean; follower_count: number }>(
                `creators/${encodeURIComponent(creator_loginid)}/follow`,
                { method: 'POST', body: { follow: !currently_following } }
            );
            setDetail(prev =>
                prev && prev.creator.loginid === creator_loginid
                    ? {
                          ...prev,
                          is_following_creator: response.following,
                          creator: { ...prev.creator, verified: prev.creator.verified },
                      }
                    : prev
            );
            setCreatorDetail(prev =>
                prev && prev.creator.loginid === creator_loginid
                    ? { ...prev, is_following: response.following, follower_count: response.follower_count }
                    : prev
            );
            setBots(prev =>
                prev.map(bot => (bot.creator.loginid === creator_loginid ? { ...bot, is_following_creator: response.following } : bot))
            );
            setCreators(prev =>
                prev.map(item => (item.loginid === creator_loginid ? { ...item, is_following: response.following, follower_count: response.follower_count } : item))
            );
            notify(response.following ? 'You now follow this creator.' : 'You stopped following this creator.', 'ok');
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const openCreator = async (loginid: string) => {
        setView('creator');
        setCreatorDetail(null);
        setDetailLoading(true);
        setMessage(null);
        try {
            const response = await marketplaceRequest<TCreatorDetail>(`creators/${encodeURIComponent(loginid)}`);
            setCreatorDetail(response);
        } catch (error) {
            notify(errorMessage(error), 'error');
            setView('home');
        } finally {
            setDetailLoading(false);
        }
    };

    const openModeration = async () => {
        setView('moderation');
        setDetailLoading(true);
        setMessage(null);
        try {
            const response = await marketplaceRequest<{ reports: TReport[] }>('admin/reports');
            setReports(response.reports);
        } catch (error) {
            notify(errorMessage(error), 'error');
            setView('home');
        } finally {
            setDetailLoading(false);
        }
    };

    const moderationAction = async (path: string, body: Record<string, unknown>, success: string) => {
        setBusy(path);
        try {
            await marketplaceRequest(path, { method: 'PATCH', body });
            notify(success, 'ok');
            if (view === 'moderation') {
                const response = await marketplaceRequest<{ reports: TReport[] }>('admin/reports');
                setReports(response.reports);
            }
            loadBots();
            if (detail) refreshDetail(detail.id).catch(() => undefined);
        } catch (error) {
            notify(errorMessage(error), 'error');
        } finally {
            setBusy('');
        }
    };

    const resetFilters = () => {
        setQuery('');
        setCategory('All');
        setMarket('All');
        setContractType('All');
        setRisk('All');
        setMinRating('0');
        setPrice('All');
        setSort('newest');
    };

    const sectionBots = (kind: 'featured' | 'trending' | 'downloads' | 'recent' | 'rated' | 'recommended') => {
        const list = [...bots];
        if (kind === 'trending') return list.sort((a, b) => b.trending_score - a.trending_score || b.downloads - a.downloads).slice(0, 4);
        if (kind === 'downloads') return list.sort((a, b) => b.downloads - a.downloads || b.updated_at - a.updated_at).slice(0, 4);
        if (kind === 'recent') return list.sort((a, b) => b.published_at - a.published_at).slice(0, 4);
        if (kind === 'rated') return list.sort((a, b) => b.rating - a.rating || b.rating_count - a.rating_count || b.downloads - a.downloads).slice(0, 4);
        if (kind === 'recommended') {
            return list
                .sort((a, b) => b.rating * 20 + b.trending_score + b.downloads * 0.5 - (a.rating * 20 + a.trending_score + a.downloads * 0.5))
                .slice(0, 4);
        }
        return list
            .sort((a, b) => Number(b.rating_count > 0) * b.rating - Number(a.rating_count > 0) * a.rating || b.downloads - a.downloads)
            .slice(0, 4);
    };

    const total_downloads = useMemo(() => bots.reduce((sum, bot) => sum + (Number(bot.downloads) || 0), 0), [bots]);
    const creator_count = useMemo(() => new Set(bots.map(bot => bot.creator.loginid)).size, [bots]);

    const cardHandlers = {
        busy,
        onDetails: openDetail,
        onDownload: downloadBot,
        onAdd: addToLibrary,
        onImport: importBot,
        onFavourite: favouriteBot,
        onCreator: openCreator,
    };

    const renderMessage = () =>
        message && (
            <div className={classNames('mk-message', `mk-message--${message.tone}`)} role={message.tone === 'error' ? 'alert' : 'status'}>
                <span>{message.text}</span>
                {message.tone === 'info' && !signed_in && (
                    <button type='button' className='mk-btn mk-btn--primary mk-btn--small' onClick={handleSignIn}>
                        Sign in with Deriv
                    </button>
                )}
                <button type='button' className='mk-message__close' aria-label='Dismiss message' onClick={() => setMessage(null)}>
                    ×
                </button>
            </div>
        );

    const BotSection = ({ title, subtitle, items }: { title: string; subtitle: string; items: MarketplaceBot[] }) => (
        <section className='mk-section'>
            <div className='mk-section__head'>
                <div>
                    <h2>{title}</h2>
                    <p>{subtitle}</p>
                </div>
            </div>
            {items.length === 0 ? (
                <p className='mk-empty mk-empty--small'>No bots in this section yet.</p>
            ) : (
                <div className='mk-grid'>
                    {items.map(bot => (
                        <BotCard key={`${title}-${bot.id}`} bot={bot} {...cardHandlers} />
                    ))}
                </div>
            )}
        </section>
    );

    if (backend_error && bots.length === 0) {
        return (
            <div className='mk-panel'>
                <div className='mk-backend-error' data-testid='mk-backend-error'>
                    <span className='mk-backend-error__icon' aria-hidden='true'>
                        ⚠
                    </span>
                    <h2>The community marketplace backend is not connected yet</h2>
                    <p>{backend_error}</p>
                    <p className='mk-backend-error__hint'>
                        The marketplace needs a Cloudflare D1 database bound as <code>MARKETPLACE_DB</code>, with{' '}
                        <code>migrations/0001_marketplace.sql</code> applied. Until then no community bots are shown and no
                        fake bots are used.
                    </p>
                    <button type='button' className='mk-btn mk-btn--primary' onClick={loadBots}>
                        Try again
                    </button>
                </div>
            </div>
        );
    }

    if (view === 'detail') {
        return (
            <div className='mk-panel' data-testid='mk-detail'>
                <button type='button' className='mk-back' onClick={() => setView('home')}>
                    ← Back to marketplace
                </button>
                {renderMessage()}
                {detail_loading && <div className='mk-loading'>Loading bot details…</div>}
                {!detail_loading && detail && (
                    <div className='mk-detail'>
                        <div className='mk-detail__hero'>
                            <BotThumbnail bot={detail} />
                            <div className='mk-detail__intro'>
                                <div className='mk-detail__badges'>
                                    <span className='mk-card__category'>{detail.category}</span>
                                    <span className={classNames('mk-badge', `mk-badge--risk-${detail.risk.toLowerCase()}`)}>{detail.risk} risk</span>
                                    <span className={classNames('mk-badge', detail.price_type === 'paid' ? 'mk-badge--paid' : 'mk-badge--free')}>
                                        {detail.price_type === 'paid' ? `Paid · $${Number(detail.price).toFixed(2)}` : 'Free'}
                                    </span>
                                    <span className='mk-badge'>v{detail.version}</span>
                                </div>
                                <h1>{detail.name}</h1>
                                <p className='mk-detail__description'>{detail.description}</p>
                                <div className='mk-detail__creator'>
                                    <button type='button' className='mk-card__creator-btn' onClick={() => openCreator(detail.creator.loginid)}>
                                        <span className='mk-avatar' aria-hidden='true'>
                                            {detail.creator.username.slice(0, 1).toUpperCase()}
                                        </span>
                                        <span>{detail.creator.username}</span>
                                        {detail.creator.verified && <span className='mk-verified'>✓ Verified</span>}
                                    </button>
                                    {!detail.is_owner && (
                                        <button
                                            type='button'
                                            className={classNames('mk-btn mk-btn--small', { 'mk-btn--primary': !detail.is_following_creator })}
                                            onClick={() => toggleFollow(detail.creator.loginid, detail.is_following_creator)}
                                            disabled={busy === `follow-${detail.creator.loginid}`}
                                        >
                                            {detail.is_following_creator ? 'Following' : 'Follow creator'}
                                        </button>
                                    )}
                                    {me?.is_admin && (
                                        <button
                                            type='button'
                                            className='mk-btn mk-btn--small'
                                            disabled={Boolean(busy)}
                                            onClick={() =>
                                                moderationAction(
                                                    `admin/creators/${encodeURIComponent(detail.creator.loginid)}`,
                                                    { verified: !detail.creator.verified },
                                                    detail.creator.verified ? 'Verification removed.' : 'Creator verified.'
                                                )
                                            }
                                        >
                                            {detail.creator.verified ? 'Remove verification' : 'Verify creator'}
                                        </button>
                                    )}
                                </div>
                                <div className='mk-detail__stats'>
                                    <div>
                                        <Stars value={detail.rating} />
                                        <strong>{detail.rating_count ? `${detail.rating.toFixed(1)} / 5` : 'No ratings yet'}</strong>
                                        <span>{detail.rating_count} ratings</span>
                                    </div>
                                    <div>
                                        <strong>{formatCount(detail.downloads)}</strong>
                                        <span>Downloads</span>
                                    </div>
                                    <div>
                                        <strong>{detail.review_count}</strong>
                                        <span>Reviews</span>
                                    </div>
                                    <div>
                                        <strong>{formatMarketplaceDate(detail.updated_at)}</strong>
                                        <span>Last updated</span>
                                    </div>
                                </div>
                                {detail.price_type === 'paid' && (
                                    <div className='mk-alert mk-alert--warn'>
                                        This bot is labelled as paid. Payments are not enabled yet, so Download, Add to Library and Import
                                        are disabled.
                                    </div>
                                )}
                                <div className='mk-detail__actions'>
                                    <button type='button' className='mk-btn mk-btn--primary' onClick={() => importBot(detail)} disabled={detail.price_type === 'paid' || busy === detail.id}>
                                        {busy === detail.id ? 'Working…' : 'Import into Bot Builder'}
                                    </button>
                                    <button type='button' className='mk-btn' onClick={() => downloadBot(detail)} disabled={detail.price_type === 'paid' || busy === detail.id}>
                                        Download XML
                                    </button>
                                    <button type='button' className='mk-btn' onClick={() => addToLibrary(detail)} disabled={detail.price_type === 'paid' || detail.in_library}>
                                        {detail.in_library ? 'In Your Library' : 'Add to Library'}
                                    </button>
                                    <button
                                        type='button'
                                        className={classNames('mk-btn', { 'mk-btn--accent': detail.is_favourite })}
                                        onClick={() => favouriteBot(detail)}
                                        disabled={busy === detail.id}
                                    >
                                        {detail.is_favourite ? '★ Favourite' : '☆ Favourite'}
                                    </button>
                                    {!detail.is_owner && (
                                        <button type='button' className='mk-btn mk-btn--ghost' onClick={() => setShowReport(open => !open)}>
                                            Report bot
                                        </button>
                                    )}
                                </div>
                                {show_report && (
                                    <div className='mk-form mk-form--compact'>
                                        <h4>Report this bot</h4>
                                        <label>
                                            Reason
                                            <select value={report_reason} onChange={event => setReportReason(event.target.value)}>
                                                <option value=''>Choose a reason</option>
                                                {(meta?.report_reasons ?? []).map(reason => (
                                                    <option key={reason} value={reason}>
                                                        {reason}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <label>
                                            Details (optional)
                                            <textarea
                                                value={report_details}
                                                maxLength={1000}
                                                rows={3}
                                                placeholder='What is wrong with this bot?'
                                                onChange={event => setReportDetails(event.target.value)}
                                            />
                                        </label>
                                        <div className='mk-form__actions'>
                                            <button type='button' className='mk-btn mk-btn--ghost' onClick={() => setShowReport(false)}>
                                                Cancel
                                            </button>
                                            <button type='button' className='mk-btn mk-btn--primary' onClick={submitReport} disabled={!report_reason || busy === 'report'}>
                                                {busy === 'report' ? 'Sending…' : 'Send report'}
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                        </div>

                        <div className='mk-detail__tabs' role='tablist' aria-label='Bot details sections'>
                            {(
                                [
                                    ['overview', 'Overview'],
                                    ['reviews', `Reviews (${detail.reviews.length})`],
                                    ['discussion', `Discussion (${detail.comments.length})`],
                                    ['versions', `Versions (${detail.versions.length})`],
                                ] as const
                            ).map(([key, label]) => (
                                <button
                                    key={key}
                                    type='button'
                                    role='tab'
                                    aria-selected={detail_tab === key}
                                    className={classNames('mk-detail__tab', { 'is-active': detail_tab === key })}
                                    onClick={() => setDetailTab(key)}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>

                        {detail_tab === 'overview' && (
                            <div className='mk-detail__grid'>
                                <div className='mk-detail__card'>
                                    <h3>Bot details</h3>
                                    <dl className='mk-detail__list'>
                                        <div>
                                            <dt>Category</dt>
                                            <dd>{detail.category}</dd>
                                        </div>
                                        <div>
                                            <dt>Risk classification</dt>
                                            <dd>{detail.risk}</dd>
                                        </div>
                                        <div>
                                            <dt>Recommended stake</dt>
                                            <dd>{detail.recommended_stake || 'Not specified'}</dd>
                                        </div>
                                        <div>
                                            <dt>Recommended duration</dt>
                                            <dd>{detail.recommended_duration || 'Not specified'}</dd>
                                        </div>
                                        <div>
                                            <dt>Version</dt>
                                            <dd>{detail.version}</dd>
                                        </div>
                                        <div>
                                            <dt>Last updated</dt>
                                            <dd>{formatMarketplaceDate(detail.updated_at)}</dd>
                                        </div>
                                        <div>
                                            <dt>First published</dt>
                                            <dd>{formatMarketplaceDate(detail.published_at)}</dd>
                                        </div>
                                        <div>
                                            <dt>Licence</dt>
                                            <dd>{detail.license}</dd>
                                        </div>
                                        <div>
                                            <dt>Redistribution</dt>
                                            <dd>{detail.redistribution.replace(/_/g, ' ')}</dd>
                                        </div>
                                        <div>
                                            <dt>Compatibility</dt>
                                            <dd>{detail.compatibility.replace(/_/g, ' ')}</dd>
                                        </div>
                                        <div>
                                            <dt>Blocks</dt>
                                            <dd>{detail.block_count}</dd>
                                        </div>
                                        <div>
                                            <dt>File</dt>
                                            <dd>
                                                {detail.file_name} ({formatCount(detail.file_size)} bytes)
                                            </dd>
                                        </div>
                                        {detail.source_url && (
                                            <div>
                                                <dt>Original source</dt>
                                                <dd>
                                                    <a href={detail.source_url} target='_blank' rel='noopener noreferrer'>
                                                        {detail.source_url}
                                                    </a>
                                                </dd>
                                            </div>
                                        )}
                                    </dl>
                                </div>
                                <div className='mk-detail__card'>
                                    <h3>Supported markets</h3>
                                    <div className='mk-card__tags'>
                                        {detail.markets.map(item => (
                                            <span key={item} className='mk-tag mk-tag--market'>
                                                {item}
                                            </span>
                                        ))}
                                    </div>
                                    <h3>Supported contract types</h3>
                                    <div className='mk-card__tags'>
                                        {detail.contract_types.map(item => (
                                            <span key={item} className='mk-tag mk-tag--contract'>
                                                {item}
                                            </span>
                                        ))}
                                    </div>
                                    <h3>Latest changelog</h3>
                                    <p className='mk-detail__changelog'>{detail.changelog || 'No changelog was provided for this version.'}</p>
                                    <div className='mk-alert mk-alert--info'>
                                        Always test a community bot on a Demo account first. No bot guarantees a profit. Importing a
                                        bot never starts it automatically.
                                    </div>
                                </div>
                            </div>
                        )}

                        {detail_tab === 'reviews' && (
                            <div className='mk-detail__grid'>
                                <div className='mk-detail__card'>
                                    <h3>{detail.my_review ? 'Update your review' : 'Rate and review this bot'}</h3>
                                    {detail.is_owner ? (
                                        <p className='mk-muted'>You cannot review your own bot.</p>
                                    ) : (
                                        <div className='mk-form'>
                                            <div className='mk-form__row'>
                                                <span>Your rating</span>
                                                <Stars value={review_rating} onChange={setReviewRating} size='lg' />
                                            </div>
                                            <label>
                                                Your review
                                                <textarea
                                                    value={review_body}
                                                    rows={4}
                                                    maxLength={1500}
                                                    placeholder='Describe your experience with this bot. One review per account.'
                                                    onChange={event => setReviewBody(event.target.value)}
                                                />
                                            </label>
                                            <div className='mk-form__actions'>
                                                <span className='mk-muted'>One review per Deriv account. Submitting again updates your review.</span>
                                                <button type='button' className='mk-btn mk-btn--primary' onClick={submitReview} disabled={!review_rating || busy === 'review'}>
                                                    {busy === 'review' ? 'Saving…' : detail.my_review ? 'Update review' : 'Submit review'}
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                                <div className='mk-detail__card'>
                                    <h3>Community reviews</h3>
                                    {detail.reviews.length === 0 ? (
                                        <p className='mk-muted'>No written reviews yet. Be the first to share your experience.</p>
                                    ) : (
                                        <ul className='mk-reviews'>
                                            {detail.reviews.map((review: MarketplaceReview) => (
                                                <li key={review.id} className='mk-review'>
                                                    <div className='mk-review__head'>
                                                        <strong>{review.author_username}</strong>
                                                        {Boolean(review.author_verified) && <span className='mk-verified'>✓ Verified</span>}
                                                        <Stars value={review.rating} size='sm' />
                                                        <span className='mk-muted'>{formatMarketplaceDate(review.updated_at)}</span>
                                                        {review.is_owner && <span className='mk-tag'>Your review</span>}
                                                    </div>
                                                    <p>{review.body}</p>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            </div>
                        )}

                        {detail_tab === 'discussion' && (
                            <div className='mk-detail__grid'>
                                <div className='mk-detail__card'>
                                    <h3>Join the discussion</h3>
                                    <div className='mk-form'>
                                        <label>
                                            Comment
                                            <textarea
                                                value={comment_body}
                                                rows={3}
                                                maxLength={1000}
                                                placeholder='Ask the creator or other traders a question.'
                                                onChange={event => setCommentBody(event.target.value)}
                                            />
                                        </label>
                                        <div className='mk-form__actions'>
                                            <span className='mk-muted'>Comments are public. Do not share account details or passwords.</span>
                                            <button type='button' className='mk-btn mk-btn--primary' onClick={submitComment} disabled={comment_body.trim().length < 2 || busy === 'comment'}>
                                                {busy === 'comment' ? 'Posting…' : 'Post comment'}
                                            </button>
                                        </div>
                                    </div>
                                </div>
                                <div className='mk-detail__card'>
                                    <h3>Comments</h3>
                                    {detail.comments.length === 0 ? (
                                        <p className='mk-muted'>No comments yet. Start the discussion.</p>
                                    ) : (
                                        <ul className='mk-comments'>
                                            {detail.comments.map((comment: MarketplaceComment) => (
                                                <li key={comment.id} className='mk-comment'>
                                                    <div className='mk-review__head'>
                                                        <strong>{comment.author_username}</strong>
                                                        {Boolean(comment.author_verified) && <span className='mk-verified'>✓ Verified</span>}
                                                        <span className='mk-muted'>{formatMarketplaceDate(comment.created_at)}</span>
                                                        {(comment.is_owner || me?.is_admin) && (
                                                            <button
                                                                type='button'
                                                                className='mk-link mk-link--danger'
                                                                onClick={() =>
                                                                    me?.is_admin && !comment.is_owner
                                                                        ? moderationAction(
                                                                              `admin/comments/${encodeURIComponent(comment.id)}`,
                                                                              { hidden: true },
                                                                              'Comment hidden.'
                                                                          )
                                                                        : deleteComment(comment)
                                                                }
                                                                disabled={Boolean(busy)}
                                                            >
                                                                Delete
                                                            </button>
                                                        )}
                                                    </div>
                                                    <p>{comment.body}</p>
                                                </li>
                                            ))}
                                        </ul>
                                    )}
                                </div>
                            </div>
                        )}

                        {detail_tab === 'versions' && (
                            <div className='mk-detail__card'>
                                <h3>Version history</h3>
                                {detail.versions.length === 0 ? (
                                    <p className='mk-muted'>No version history is available.</p>
                                ) : (
                                    <ol className='mk-versions'>
                                        {detail.versions.map(version => (
                                            <li key={version.id}>
                                                <div className='mk-versions__head'>
                                                    <strong>v{version.version}</strong>
                                                    <span className='mk-muted'>{formatMarketplaceDate(version.created_at)}</span>
                                                    <span className='mk-tag'>{version.file_name}</span>
                                                </div>
                                                <p>{version.changelog || 'No changelog was provided.'}</p>
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    if (view === 'creator') {
        return (
            <div className='mk-panel' data-testid='mk-creator'>
                <button type='button' className='mk-back' onClick={() => setView('home')}>
                    ← Back to marketplace
                </button>
                {renderMessage()}
                {detail_loading && <div className='mk-loading'>Loading creator profile…</div>}
                {!detail_loading && creator_detail && (
                    <>
                        <div className='mk-creator-hero'>
                            <span className='mk-avatar mk-avatar--large' aria-hidden='true'>
                                {creator_detail.creator.username.slice(0, 1).toUpperCase()}
                            </span>
                            <div className='mk-creator-hero__info'>
                                <h1>
                                    {creator_detail.creator.username}
                                    {creator_detail.creator.verified && <span className='mk-verified'>✓ Verified creator</span>}
                                </h1>
                                <p>{creator_detail.creator.bio || 'This creator has not added a bio yet.'}</p>
                                <div className='mk-creator-hero__stats'>
                                    <span>
                                        <strong>{creator_detail.totals.bots}</strong> published bots
                                    </span>
                                    <span>
                                        <strong>{formatCount(creator_detail.totals.downloads)}</strong> downloads
                                    </span>
                                    <span>
                                        <strong>{creator_detail.follower_count}</strong> followers
                                    </span>
                                    <span>Member since {formatMarketplaceDate(creator_detail.creator.created_at)}</span>
                                </div>
                            </div>
                            <div className='mk-creator-hero__actions'>
                                {!creator_detail.is_self && (
                                    <button
                                        type='button'
                                        className={classNames('mk-btn', { 'mk-btn--primary': !creator_detail.is_following })}
                                        onClick={() => toggleFollow(creator_detail.creator.loginid, creator_detail.is_following)}
                                        disabled={busy === `follow-${creator_detail.creator.loginid}`}
                                    >
                                        {creator_detail.is_following ? 'Following' : 'Follow creator'}
                                    </button>
                                )}
                                {me?.is_admin && (
                                    <button
                                        type='button'
                                        className='mk-btn'
                                        onClick={() =>
                                            moderationAction(
                                                `admin/creators/${encodeURIComponent(creator_detail.creator.loginid)}`,
                                                { verified: !creator_detail.creator.verified },
                                                creator_detail.creator.verified ? 'Verification removed.' : 'Creator verified.'
                                            )
                                        }
                                    >
                                        {creator_detail.creator.verified ? 'Remove verification' : 'Verify creator'}
                                    </button>
                                )}
                            </div>
                        </div>
                        <h2 className='mk-section-title'>Published bots</h2>
                        {creator_detail.bots.length === 0 ? (
                            <p className='mk-empty'>This creator has no published bots yet.</p>
                        ) : (
                            <div className='mk-grid'>
                                {creator_detail.bots.map(bot => (
                                    <BotCard key={bot.id} bot={bot} {...cardHandlers} />
                                ))}
                            </div>
                        )}
                    </>
                )}
            </div>
        );
    }

    if (view === 'moderation') {
        return (
            <div className='mk-panel' data-testid='mk-moderation'>
                <button type='button' className='mk-back' onClick={() => setView('home')}>
                    ← Back to marketplace
                </button>
                <h1 className='mk-section-title'>Moderation</h1>
                {renderMessage()}
                {detail_loading && <div className='mk-loading'>Loading reports…</div>}
                {!detail_loading && (
                    <>
                        <p className='mk-muted mk-mb'>
                            Reports from the community. Verify a creator only after checking their identity. You can also hide reviews
                            and comments from bot detail pages.
                        </p>
                        {reports.length === 0 ? (
                            <p className='mk-empty'>No reports have been submitted.</p>
                        ) : (
                            <div className='mk-reports'>
                                {reports.map(report => (
                                    <article key={report.id} className='mk-report'>
                                        <div className='mk-report__head'>
                                            <strong>{report.bot_name || report.bot_id}</strong>
                                            <span className={classNames('mk-badge', `mk-badge--${report.status === 'open' ? 'warn' : 'ok'}`)}>
                                                {report.status}
                                            </span>
                                            <span className='mk-tag'>Bot status: {report.bot_status}</span>
                                        </div>
                                        <p>
                                            <strong>Reason:</strong> {report.reason}
                                        </p>
                                        {report.details && <p>{report.details}</p>}
                                        <p className='mk-muted'>
                                            Reported by {report.reporter_username || report.user_loginid} on {formatMarketplaceDate(report.created_at)}
                                        </p>
                                        <div className='mk-card__manage'>
                                            {report.status === 'open' && (
                                                <>
                                                    <button
                                                        type='button'
                                                        className='mk-link'
                                                        onClick={() => moderationAction(`admin/reports/${report.id}`, { status: 'resolved' }, 'Report resolved.')}
                                                    >
                                                        Mark resolved
                                                    </button>
                                                    <button
                                                        type='button'
                                                        className='mk-link'
                                                        onClick={() => moderationAction(`admin/reports/${report.id}`, { status: 'dismissed' }, 'Report dismissed.')}
                                                    >
                                                        Dismiss
                                                    </button>
                                                </>
                                            )}
                                            <button
                                                type='button'
                                                className='mk-link'
                                                onClick={() => moderationAction(`admin/bots/${report.bot_id}`, { status: 'hidden' }, 'Bot hidden from the marketplace.')}
                                            >
                                                Hide bot
                                            </button>
                                            <button
                                                type='button'
                                                className='mk-link'
                                                onClick={() => moderationAction(`admin/bots/${report.bot_id}`, { status: 'rejected' }, 'Bot rejected.')}
                                            >
                                                Reject bot
                                            </button>
                                            <button
                                                type='button'
                                                className='mk-link'
                                                onClick={() => moderationAction(`admin/bots/${report.bot_id}`, { status: 'published' }, 'Bot restored to the marketplace.')}
                                            >
                                                Restore bot
                                            </button>
                                            <button type='button' className='mk-link' onClick={() => openDetail({ id: report.bot_id } as MarketplaceBot)}>
                                                Open bot
                                            </button>
                                        </div>
                                    </article>
                                ))}
                            </div>
                        )}
                    </>
                )}
            </div>
        );
    }

    // Home
    return (
        <div className='mk-panel' data-testid='mk-home'>
            <div className='mk-hero'>
                <div className='mk-hero__content'>
                    <span className='mk-hero__eyebrow'>DAVIES COMMUNITY · BOT MARKETPLACE</span>
                    <h1>Find, inspect and import community trading bots.</h1>
                    <p>
                        Every bot is a real Deriv Blockly XML strategy. Check its compatibility, read the reviews, then import it
                        into your Bot Builder. Importing never starts a bot.
                    </p>
                    <div className='mk-hero__search'>
                        <span aria-hidden='true'>⌕</span>
                        <input
                            type='search'
                            value={query}
                            onChange={event => setQuery(event.target.value)}
                            placeholder='Search bots, creators, markets or contract types'
                            aria-label='Search the bot marketplace'
                            data-testid='mk-search'
                        />
                        {query && (
                            <button type='button' aria-label='Clear search' onClick={() => setQuery('')}>
                                ×
                            </button>
                        )}
                    </div>
                    <div className='mk-hero__stats'>
                        <div>
                            <strong>{bots.length}</strong>
                            <span>Community bots</span>
                        </div>
                        <div>
                            <strong>{creator_count}</strong>
                            <span>Creators</span>
                        </div>
                        <div>
                            <strong>{formatCount(total_downloads)}</strong>
                            <span>Downloads</span>
                        </div>
                        <div>
                            <strong>{creators.reduce((max, item) => Math.max(max, item.bot_count), 0)}</strong>
                            <span>Top creator bots</span>
                        </div>
                    </div>
                </div>
            </div>

            {renderMessage()}

            {!signed_in && (
                <div className='mk-alert mk-alert--info mk-alert--row'>
                    <span>Sign in with Deriv to publish bots, rate, review, comment, follow creators and save to your library.</span>
                    <button type='button' className='mk-btn mk-btn--small mk-btn--primary' onClick={handleSignIn}>
                        Sign in with Deriv
                    </button>
                </div>
            )}

            <div className='mk-categories' role='group' aria-label='Marketplace categories'>
                {categories.map(item => (
                    <button
                        key={item}
                        type='button'
                        className={classNames('mk-category-chip', { 'is-active': category === item })}
                        aria-pressed={category === item}
                        onClick={() => setCategory(item)}
                        data-testid={`mk-category-${item}`}
                    >
                        {item}
                    </button>
                ))}
            </div>

            <div className='mk-filters' role='group' aria-label='Marketplace filters'>
                <label>
                    <span>Market</span>
                    <select value={market} onChange={event => setMarket(event.target.value)} aria-label='Filter by market'>
                        <option value='All'>All markets</option>
                        {all_markets.map(item => (
                            <option key={item} value={item}>
                                {item}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    <span>Contract type</span>
                    <select value={contract_type} onChange={event => setContractType(event.target.value)} aria-label='Filter by contract type'>
                        <option value='All'>All contract types</option>
                        {all_contract_types.map(item => (
                            <option key={item} value={item}>
                                {item}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    <span>Risk level</span>
                    <select value={risk} onChange={event => setRisk(event.target.value)} aria-label='Filter by risk level'>
                        <option value='All'>All risk levels</option>
                        {(meta?.risk_levels ?? ['Low', 'Medium', 'High']).map(item => (
                            <option key={item} value={item}>
                                {item}
                            </option>
                        ))}
                    </select>
                </label>
                <label>
                    <span>Minimum rating</span>
                    <select value={min_rating} onChange={event => setMinRating(event.target.value)} aria-label='Filter by minimum rating'>
                        <option value='0'>Any rating</option>
                        <option value='3'>3 stars and up</option>
                        <option value='4'>4 stars and up</option>
                        <option value='4.5'>4.5 stars and up</option>
                    </select>
                </label>
                <label>
                    <span>Price</span>
                    <select value={price} onChange={event => setPrice(event.target.value)} aria-label='Filter by price'>
                        <option value='All'>Free and paid</option>
                        <option value='free'>Free only</option>
                        <option value='paid'>Paid only</option>
                    </select>
                </label>
                <label>
                    <span>Sort by</span>
                    <select value={sort} onChange={event => setSort(event.target.value as TSort)} aria-label='Sort marketplace bots'>
                        {(Object.keys(SORT_LABELS) as TSort[]).map(item => (
                            <option key={item} value={item}>
                                {SORT_LABELS[item]}
                            </option>
                        ))}
                    </select>
                </label>
                <button type='button' className='mk-btn mk-btn--ghost mk-btn--small' onClick={resetFilters} disabled={!is_filtering}>
                    Reset filters
                </button>
                {me?.is_admin && (
                    <button type='button' className='mk-btn mk-btn--small mk-btn--moderation' onClick={openModeration}>
                        Moderation
                    </button>
                )}
            </div>

            {loading && bots.length === 0 && <div className='mk-loading'>Loading the community marketplace…</div>}

            {!loading && bots.length === 0 && (
                <div className='mk-empty mk-empty--hero'>
                    <h2>No community bots have been published yet</h2>
                    <p>
                        The marketplace uses real submissions only. It does not show hardcoded or sample bots. Publish your first
                        Deriv XML bot from the Publish Bot tab, or use the External Import tab to inspect a bot you already have.
                    </p>
                </div>
            )}

            {is_filtering && bots.length > 0 && (
                <section className='mk-section'>
                    <div className='mk-section__head'>
                        <div>
                            <h2>Results</h2>
                            <p>
                                {filtered.length} bot{filtered.length === 1 ? '' : 's'} match your search and filters.
                            </p>
                        </div>
                    </div>
                    {filtered.length === 0 ? (
                        <p className='mk-empty'>No bot matches these filters. Reset the filters or try another search.</p>
                    ) : (
                        <div className='mk-grid'>
                            {filtered.map(bot => (
                                <BotCard key={bot.id} bot={bot} {...cardHandlers} />
                            ))}
                        </div>
                    )}
                </section>
            )}

            {!is_filtering && bots.length > 0 && (
                <>
                    <BotSection title='Featured bots' subtitle='Highly rated community strategies with real results.' items={sectionBots('featured')} />
                    <BotSection title='Trending now' subtitle='Bots with the most downloads in the last seven days.' items={sectionBots('trending')} />
                    <BotSection title='Most downloaded' subtitle='The community favourites, ranked by downloads.' items={sectionBots('downloads')} />
                    <BotSection title='Recently published' subtitle='The newest strategies from community creators.' items={sectionBots('recent')} />
                    <BotSection title='Highest rated' subtitle='Bots that earned the best review scores.' items={sectionBots('rated')} />
                    <BotSection title='Recommended for you' subtitle='A mix of rating, recent activity and downloads.' items={sectionBots('recommended')} />
                </>
            )}

            {creators.length > 0 && (
                <section className='mk-section'>
                    <div className='mk-section__head'>
                        <div>
                            <h2>Community creators</h2>
                            <p>Meet the people publishing bots on Davies Trading Hub.</p>
                        </div>
                    </div>
                    <div className='mk-creators'>
                        {creators.map(creator => (
                            <article key={creator.loginid} className='mk-creator-card'>
                                <span className='mk-avatar mk-avatar--large' aria-hidden='true'>
                                    {creator.username.slice(0, 1).toUpperCase()}
                                </span>
                                <div>
                                    <h3>
                                        {creator.username}
                                        {creator.verified && <span className='mk-verified'>✓ Verified</span>}
                                    </h3>
                                    <p>
                                        {creator.bot_count} bot{creator.bot_count === 1 ? '' : 's'} · {formatCount(creator.downloads)} downloads ·{' '}
                                        {creator.follower_count} followers
                                    </p>
                                </div>
                                <div className='mk-creator-card__actions'>
                                    <button type='button' className='mk-btn mk-btn--small' onClick={() => openCreator(creator.loginid)}>
                                        View profile
                                    </button>
                                    {!me || me.loginid !== creator.loginid ? (
                                        <button
                                            type='button'
                                            className={classNames('mk-btn mk-btn--small', { 'mk-btn--primary': !creator.is_following })}
                                            onClick={() => toggleFollow(creator.loginid, creator.is_following)}
                                        >
                                            {creator.is_following ? 'Following' : 'Follow'}
                                        </button>
                                    ) : null}
                                </div>
                            </article>
                        ))}
                    </div>
                </section>
            )}

            <div className='mk-footnote'>
                <strong>Trade safely.</strong> Community bots come from other users. Check the XML and test on a Demo account. No
                bot guarantees a profit. Paid labels are shown for information only; payments are disabled.
            </div>
        </div>
    );
});

export default MarketplacePanel;

export const marketplaceCategoriesFallback = [
    'Digit Over/Under Bots',
    'Even/Odd Bots',
    'Rise/Fall Bots',
    'Higher/Lower Bots',
    'Matches/Differs Bots',
    'Only Ups/Only Downs',
    'Martingale Bots',
    'Scalping Bots',
    'Volatility Index Bots',
    'Crash/Boom Bots',
    'Range Breakout Bots',
    'AI Trading Strategies',
    'Beginner Bots',
    'Advanced Bots',
    'Custom Strategies',
];

export const useMarketplaceMetaFallback = () => null;
export const _unusedDetailToBot = (bot: MarketplaceBotDetail): MarketplaceBot => bot;
