import { getOAuthSession } from '@/utils/deriv-oauth';

export type MarketplaceCreator = {
    loginid: string;
    username: string;
    verified: boolean;
};

export type MarketplaceBot = {
    id: string;
    name: string;
    description: string;
    category: string;
    markets: string[];
    contract_types: string[];
    recommended_stake: string;
    recommended_duration: string;
    risk: 'Low' | 'Medium' | 'High' | string;
    thumbnail: string;
    version: string;
    changelog: string;
    license: string;
    redistribution: string;
    price_type: 'free' | 'paid' | string;
    price: number;
    status: string;
    compatibility: string;
    block_count: number;
    file_name: string;
    file_size: number;
    source_url: string;
    downloads: number;
    rating: number;
    rating_count: number;
    review_count: number;
    trending_score: number;
    creator: MarketplaceCreator;
    created_at: number;
    updated_at: number;
    published_at: number;
    is_owner: boolean;
    is_favourite: boolean;
    is_following_creator: boolean;
    in_library: boolean;
    library_id?: string;
    folder?: string;
    saved_at?: number;
};

export type MarketplaceReview = {
    id: string;
    rating: number;
    body: string;
    created_at: number;
    updated_at: number;
    user_loginid: string;
    author_username: string;
    author_verified: number | boolean;
    is_owner?: boolean;
};

export type MarketplaceComment = {
    id: string;
    body: string;
    created_at: number;
    user_loginid: string;
    author_username: string;
    author_verified: number | boolean;
    is_owner?: boolean;
};

export type MarketplaceVersion = {
    id: string;
    version: string;
    changelog: string;
    file_name: string;
    file_size: number;
    created_by: string;
    created_at: number;
};

export type MarketplaceBotDetail = MarketplaceBot & {
    versions: MarketplaceVersion[];
    reviews: MarketplaceReview[];
    comments: MarketplaceComment[];
    my_rating: number;
    my_review: { id: string; rating: number; body: string; updated_at: number } | null;
};

export type MarketplaceProfile = {
    loginid: string;
    username: string;
    bio: string;
    verified: boolean | number;
    created_at: number;
};

export type MarketplaceMeta = {
    categories: string[];
    risk_levels: string[];
    licenses: string[];
    redistribution: string[];
    report_reasons: string[];
    payments_enabled: boolean;
    require_approval: boolean;
    max_xml_bytes: number;
    known_blocks: string[];
};

export type MarketplaceError = Error & { status?: number; details?: string[] };

const API_ROOT = '/api/marketplace';

const authHeaders = (): Record<string, string> => {
    const session = getOAuthSession();
    if (!session?.access_token) return {};
    return {
        Authorization: `Bearer ${session.access_token}`,
        'X-Davies-Account': session.active_account_id || '',
    };
};

export const isMarketplaceSignedIn = (): boolean => Boolean(getOAuthSession()?.access_token);

const makeError = (message: string, status?: number, details?: string[]): MarketplaceError => {
    const error = new Error(message) as MarketplaceError;
    error.status = status;
    error.details = details;
    return error;
};

export const marketplaceRequest = async <T>(
    path: string,
    options: { method?: string; body?: unknown } = {}
): Promise<T> => {
    const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders() };
    let body: string | undefined;
    if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(options.body);
    }
    let response: Response;
    try {
        response = await fetch(`${API_ROOT}/${path.replace(/^\/+/, '')}`, {
            method: options.method || 'GET',
            headers,
            body,
            cache: 'no-store',
            credentials: 'same-origin',
        });
    } catch {
        throw makeError('The marketplace service could not be reached. Check your connection and try again.');
    }
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
        throw makeError('The marketplace service is not available on this deployment.', response.status);
    }
    let payload: Record<string, unknown> = {};
    try {
        payload = (await response.json()) as Record<string, unknown>;
    } catch {
        payload = {};
    }
    if (!response.ok) {
        throw makeError(
            String(payload.error || `The marketplace request failed (HTTP ${response.status}).`),
            response.status,
            Array.isArray(payload.errors) ? (payload.errors as string[]) : undefined
        );
    }
    return payload as T;
};

/** Download the real XML file text. */
export const marketplaceFetchXml = async (bot_id: string, count_download = true): Promise<string> => {
    const response = await fetch(`${API_ROOT}/bots/${encodeURIComponent(bot_id)}/${count_download ? 'download' : 'file'}`, {
        headers: { ...authHeaders(), Accept: 'application/xml,text/xml,*/*' },
        cache: 'no-store',
        credentials: 'same-origin',
    });
    if (response.ok) return response.text();
    const contentType = response.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
        const payload = (await response.json().catch(() => ({}))) as { error?: string };
        throw makeError(payload.error || `The bot file could not be downloaded (HTTP ${response.status}).`, response.status);
    }
    throw makeError('The bot file could not be downloaded. The marketplace service may not be configured.', response.status);
};

export const saveXmlFile = (file_name: string, xml: string) => {
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file_name || 'davies-bot.xml';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
};
