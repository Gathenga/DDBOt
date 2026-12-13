export type TBotLibraryEntry = {
    id: string;
    name: string;
    description: string;
    category: string;
    xml: string;
    created_at: number;
    updated_at: number;
    favourite: boolean;
};

export type TBotLibraryInput = {
    name: string;
    xml: string;
    description?: string;
    category?: string;
    created_at?: number;
};

export const BOT_CATEGORIES = [
    'Uncategorised',
    'Scalping',
    'Martingale',
    'Trend',
    'Grid',
    'Experimental',
    'Imported',
] as const;

const KEY_PREFIX = 'davies-bot-library:';
const MAX_BOTS = 60;

export const getLibraryKey = (scope: string): string => `${KEY_PREFIX}${scope || 'guest'}`;

export const getLibraryScope = (loginid?: string): string => loginid || 'guest';

const sortBots = (bots: TBotLibraryEntry[]): TBotLibraryEntry[] =>
    [...bots].sort((a, b) => b.updated_at - a.updated_at);

export const loadBots = (scope: string): TBotLibraryEntry[] => {
    try {
        const raw = window.localStorage.getItem(getLibraryKey(scope));
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return sortBots(
            parsed.filter(
                (bot): bot is TBotLibraryEntry =>
                    !!bot && typeof bot.id === 'string' && typeof bot.xml === 'string' && typeof bot.name === 'string'
            )
        );
    } catch {
        return [];
    }
};

export const persistBots = (scope: string, bots: TBotLibraryEntry[]): boolean => {
    try {
        window.localStorage.setItem(getLibraryKey(scope), JSON.stringify(sortBots(bots).slice(0, MAX_BOTS)));
        return true;
    } catch {
        return false;
    }
};

const makeId = (): string =>
    `bot_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;

export const addBot = (scope: string, input: TBotLibraryInput): TBotLibraryEntry | null => {
    const name = input.name.trim();
    if (!name || !input.xml.trim()) return null;
    const now = Date.now();
    const bot: TBotLibraryEntry = {
        id: makeId(),
        name,
        description: input.description?.trim() ?? '',
        category: input.category && input.category.trim() ? input.category : 'Uncategorised',
        xml: input.xml,
        created_at: input.created_at ?? now,
        updated_at: now,
        favourite: false,
    };
    const bots = loadBots(scope);
    if (!persistBots(scope, [bot, ...bots])) return null;
    return bot;
};

export const updateBot = (
    scope: string,
    id: string,
    patch: Partial<Pick<TBotLibraryEntry, 'name' | 'description' | 'category' | 'xml' | 'favourite'>>
): boolean => {
    const bots = loadBots(scope);
    const index = bots.findIndex(bot => bot.id === id);
    if (index < 0) return false;
    const next = { ...bots[index], ...patch, updated_at: Date.now() };
    if (!next.name.trim() || !next.xml.trim()) return false;
    next.name = next.name.trim();
    next.description = next.description.trim();
    bots[index] = next;
    return persistBots(scope, bots);
};

export const removeBot = (scope: string, id: string): boolean => {
    const bots = loadBots(scope);
    const next = bots.filter(bot => bot.id !== id);
    if (next.length === bots.length) return false;
    return persistBots(scope, next);
};

export const duplicateBot = (scope: string, id: string): TBotLibraryEntry | null => {
    const source = loadBots(scope).find(bot => bot.id === id);
    if (!source) return null;
    const copy = addBot(scope, {
        name: `${source.name} copy`.slice(0, 50),
        xml: source.xml,
        description: source.description,
        category: source.category,
    });
    return copy;
};

export const toggleFavourite = (scope: string, id: string): boolean => {
    const bots = loadBots(scope);
    const bot = bots.find(entry => entry.id === id);
    if (!bot) return false;
    return updateBot(scope, id, { favourite: !bot.favourite });
};

export const seedBots = (
    scope: string,
    seeds: Array<{ id?: string; name: string; xml: string; timestamp?: number }>
): TBotLibraryEntry[] => {
    const existing = loadBots(scope);
    if (existing.length > 0 || seeds.length === 0) return existing;
    const seeded = seeds
        .filter(seed => !!seed.xml)
        .slice(0, MAX_BOTS)
        .map(seed => ({
            id: seed.id || makeId(),
            name: seed.name || 'Imported bot',
            description: '',
            category: 'Imported',
            xml: seed.xml,
            created_at: seed.timestamp ?? Date.now(),
            updated_at: seed.timestamp ?? Date.now(),
            favourite: false,
        }));
    persistBots(scope, seeded);
    return sortBots(seeded);
};

export const getBotXmlName = (name: string): string =>
    `${name.trim().replace(/[^a-z0-9-_ ]/gi, '').replace(/\s+/g, '-') || 'davies-bot'}.xml`;
