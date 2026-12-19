import { isMarketplaceSignedIn, marketplaceRequest } from '@/pages/free-bots/marketplace-api';

/**
 * Persistent personal bot library API.
 * Bots are stored privately as draft rows in the MARKETPLACE_DB database under
 * the signed-in Deriv account. Private saving never publishes a bot.
 */
export type TPersonalBot = {
    id: string;
    name: string;
    description: string;
    category: string;
    folder: string;
    file_name: string;
    source: string;
    favourite: boolean;
    block_count: number;
    compatibility: string;
    created_at: number;
    updated_at: number;
    has_xml: boolean;
    xml?: string;
};

export type TPersonalBotInput = {
    id?: string;
    name: string;
    xml: string;
    description?: string;
    category?: string;
    folder?: string;
    file_name?: string;
    source?: string;
};

export type TPersonalBotError = Error & { status?: number; code?: string };

export const PERSONAL_LIBRARY_CACHE_PREFIX = 'davies-personal-bots-cache:';

export const isPersonalLibrarySignedIn = (): boolean => isMarketplaceSignedIn();

const asError = (error: unknown): TPersonalBotError => {
    if (error instanceof Error) return error as TPersonalBotError;
    return new Error('The personal bot library request failed.') as TPersonalBotError;
};

export const listPersonalBots = async (): Promise<{ bots: TPersonalBot[]; online: boolean; error?: string }> => {
    try {
        const response = await marketplaceRequest<{ bots: TPersonalBot[] }>('my/library');
        return { bots: response.bots || [], online: true };
    } catch (error) {
        const err = asError(error);
        return {
            bots: [],
            online: false,
            error: err.message || 'The personal bot library is not available.',
        };
    }
};

export const fetchPersonalBot = async (id: string): Promise<TPersonalBot> => {
    const response = await marketplaceRequest<{ bot: TPersonalBot }>(`my/library/${encodeURIComponent(id)}`);
    if (!response.bot?.xml) throw new Error('The saved bot XML is missing.');
    return response.bot;
};

export const createPersonalBot = async (input: TPersonalBotInput): Promise<TPersonalBot> => {
    const response = await marketplaceRequest<{ bot: TPersonalBot; message: string }>('my/library', {
        method: 'POST',
        body: input,
    });
    return response.bot;
};

export const updatePersonalBot = async (
    id: string,
    patch: Partial<Pick<TPersonalBot, 'name' | 'description' | 'category' | 'folder' | 'favourite' | 'file_name'>> & {
        xml?: string;
    }
): Promise<TPersonalBot> => {
    const response = await marketplaceRequest<{ bot: TPersonalBot }>(`my/library/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: patch,
    });
    return response.bot;
};

export const deletePersonalBot = async (id: string): Promise<void> => {
    await marketplaceRequest(`my/library/${encodeURIComponent(id)}`, { method: 'DELETE' });
};

/** Save a bot when signed in (server), and keep a local mirror for offline use. */
export const savePersonalBotToAccount = async (
    loginid: string,
    input: TPersonalBotInput
): Promise<{ ok: true; bot: TPersonalBot } | { ok: false; error: string; code?: string; offline?: boolean }> => {
    if (!loginid || !isMarketplaceSignedIn()) {
        return { ok: false, error: 'Sign in with Deriv to save bots to your account.', code: 'NOT_SIGNED_IN' };
    }
    try {
        const bot = input.id ? await createPersonalBot(input) : await createPersonalBot(input);
        return { ok: true, bot };
    } catch (error) {
        const err = asError(error);
        return { ok: false, error: err.message, code: err.code, offline: !err.status };
    }
};

export const cachePersonalBots = (loginid: string, bots: TPersonalBot[]): void => {
    try {
        window.localStorage.setItem(`${PERSONAL_LIBRARY_CACHE_PREFIX}${loginid}`, JSON.stringify(bots));
    } catch {
        // Cache is optional.
    }
};

export const readCachedPersonalBots = (loginid: string): TPersonalBot[] => {
    try {
        const raw = window.localStorage.getItem(`${PERSONAL_LIBRARY_CACHE_PREFIX}${loginid}`);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        return Array.isArray(parsed) ? (parsed as TPersonalBot[]) : [];
    } catch {
        return [];
    }
};
