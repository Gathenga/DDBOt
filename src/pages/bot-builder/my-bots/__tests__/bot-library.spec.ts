import {
    addBot,
    duplicateBot,
    getLibraryKey,
    getLibraryScope,
    loadBots,
    removeBot,
    seedBots,
    toggleFavourite,
    updateBot,
} from '../bot-library';

const XML = '<xml is_dbot="true"><block type="trade_definition"/></xml>';

describe('bot library', () => {
    beforeEach(() => window.localStorage.clear());

    it('adds and loads a bot for one user', () => {
        const bot = addBot('CR123', { name: 'My bot', xml: XML, description: 'Test bot', category: 'Scalping' });
        expect(bot).not.toBeNull();
        const bots = loadBots('CR123');
        expect(bots).toHaveLength(1);
        expect(bots[0]).toMatchObject({ name: 'My bot', description: 'Test bot', category: 'Scalping' });
        expect(window.localStorage.getItem(getLibraryKey('CR123'))).toContain('My bot');
    });

    it('keeps libraries isolated per account', () => {
        addBot('CR123', { name: 'User one bot', xml: XML });
        addBot('CR456', { name: 'User two bot', xml: XML });
        expect(loadBots('CR123').map(bot => bot.name)).toEqual(['User one bot']);
        expect(loadBots('CR456').map(bot => bot.name)).toEqual(['User two bot']);
        expect(getLibraryScope()).toBe('guest');
    });

    it('renames and updates a bot', () => {
        const bot = addBot('CR123', { name: 'Old name', xml: XML })!;
        expect(updateBot('CR123', bot.id, { name: 'New name', category: 'Trend' })).toBe(true);
        expect(loadBots('CR123')[0]).toMatchObject({ name: 'New name', category: 'Trend' });
    });

    it('does not accept an empty name', () => {
        const bot = addBot('CR123', { name: 'Bot', xml: XML })!;
        expect(updateBot('CR123', bot.id, { name: '   ' })).toBe(false);
    });

    it('duplicates a bot with a copy name', () => {
        const bot = addBot('CR123', { name: 'Original', xml: XML })!;
        const copy = duplicateBot('CR123', bot.id);
        expect(copy?.name).toBe('Original copy');
        expect(loadBots('CR123')).toHaveLength(2);
    });

    it('toggles a favourite', () => {
        const bot = addBot('CR123', { name: 'Fav', xml: XML })!;
        expect(toggleFavourite('CR123', bot.id)).toBe(true);
        expect(loadBots('CR123')[0].favourite).toBe(true);
        toggleFavourite('CR123', bot.id);
        expect(loadBots('CR123')[0].favourite).toBe(false);
    });

    it('removes a bot', () => {
        const bot = addBot('CR123', { name: 'Delete me', xml: XML })!;
        expect(removeBot('CR123', bot.id)).toBe(true);
        expect(loadBots('CR123')).toHaveLength(0);
        expect(removeBot('CR123', 'missing')).toBe(false);
    });

    it('seeds from existing DBot saves once', () => {
        seedBots('CR123', [{ id: 'legacy1', name: 'Legacy bot', xml: XML, timestamp: 1 }]);
        expect(loadBots('CR123')[0]).toMatchObject({ name: 'Legacy bot', category: 'Imported' });
        seedBots('CR123', [{ id: 'legacy2', name: 'Second seed', xml: XML }]);
        expect(loadBots('CR123')).toHaveLength(1);
    });
});
