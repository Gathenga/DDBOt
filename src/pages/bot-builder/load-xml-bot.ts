import { ApiHelpers, DBot, load, save_types } from '@/external/bot-skeleton';
import { refreshTradeDefinitionOptions } from '@/external/bot-skeleton/scratch/utils';
import { normaliseLegacyBotXml, validateBotXml } from './xml-import/xml-validator';
import { getBotBlockly } from './blockly-access';

export type TLoadXmlBotOptions = {
    xml: string;
    file_name: string;
    display_name?: string;
    timeout_ms?: number;
};

export type TLoadXmlBotResult = { ok: true } | { ok: false; error: string };

const wait = (ms: number) => new Promise(resolve => window.setTimeout(resolve, ms));

/** Pending bot handed from a standalone page (Free Bots, Analysis Tool) to the main app. */
export const PENDING_BUILDER_BOT_KEY = 'davies-pending-builder-bot';

export type TPendingBuilderBot = {
    xml: string;
    file_name: string;
    display_name?: string;
};

export const takePendingBuilderBot = (): TPendingBuilderBot | null => {
    try {
        const raw = window.sessionStorage.getItem(PENDING_BUILDER_BOT_KEY);
        if (!raw) return null;
        window.sessionStorage.removeItem(PENDING_BUILDER_BOT_KEY);
        const parsed = JSON.parse(raw) as TPendingBuilderBot;
        if (!parsed || typeof parsed.xml !== 'string' || !parsed.file_name) return null;
        return parsed;
    } catch {
        return null;
    }
};

const waitForBotBuilder = async (timeout_ms: number) => {
    const started = Date.now();
    while (Date.now() - started < timeout_ms) {
        const blockly = getBotBlockly();
        const has_blocks = Object.keys(blockly?.Blocks ?? {}).length > 0;
        if (blockly?.derivWorkspace && has_blocks) return blockly;
        await wait(60);
    }
    return getBotBlockly();
};

/**
 * Validate a Deriv XML bot and load it into the real Bot Builder workspace.
 * It never starts a bot. The caller switches the tab and shows the toast.
 */
export const loadXmlIntoBotBuilder = async ({
    xml,
    file_name,
    display_name,
    timeout_ms = 6000,
}: TLoadXmlBotOptions): Promise<TLoadXmlBotResult> => {
    // The Bot Builder lives only on the main app route. A standalone page
    // (Free Bots, Analysis Tool) has no workspace, so hand the bot to the main
    // app instead of waiting for a workspace that will never appear.
    if (typeof window !== 'undefined' && window.location.pathname !== '/') {
        try {
            const pending: TPendingBuilderBot = { xml, file_name, display_name };
            window.sessionStorage.setItem(PENDING_BUILDER_BOT_KEY, JSON.stringify(pending));
        } catch {
            return {
                ok: false,
                error: 'The bot could not be passed to the Bot Builder. Open the main app page and try again.',
            };
        }
        window.location.assign('/?open_bot=1#bot_builder');
        return { ok: true };
    }

    const blockly = await waitForBotBuilder(timeout_ms);
    const workspace = blockly?.derivWorkspace;
    const known_blocks = Object.keys(blockly?.Blocks ?? {});

    if (!workspace || known_blocks.length === 0) {
        return { ok: false, error: 'The Bot Builder is still loading. Wait a moment and try again.' };
    }

    const prepared_xml = normaliseLegacyBotXml(xml);
    const validation = validateBotXml(
        { name: file_name, size: prepared_xml.length, text: prepared_xml },
        known_blocks
    );
    if (!validation.ok) {
        return { ok: false, error: validation.errors[0] || 'This bot file is not valid.' };
    }

    try {
        const result = (await load({
            block_string: prepared_xml,
            file_name: display_name || validation.bot_name || file_name,
            workspace,
            from: save_types.LOCAL,
            strategy_id: null,
            drop_event: {},
            showIncompatibleStrategyDialog: false,
            show_snackbar: false,
        })) as { error?: string } | undefined;

        if (result?.error) return { ok: false, error: result.error };

        const top_blocks = workspace.getTopBlocks(false);
        if (!top_blocks.length) {
            return { ok: false, error: 'The bot did not load any blocks. The workspace was not changed.' };
        }

        // Make sure the dropdowns use the live Deriv market list. If the list
        // was still loading during the load, populate the blocks again now.
        try {
            const active_symbols = ApiHelpers?.instance?.active_symbols;
            if (active_symbols?.retrieveActiveSymbols) {
                await Promise.race([active_symbols.retrieveActiveSymbols(), wait(4000)]);
            }
        } catch {
            // Keep the loaded bot; the next connection refresh fills the lists.
        }
        refreshTradeDefinitionOptions(workspace);
        const market_block = workspace.getAllBlocks(true).find(block => block.type === 'trade_definition_market');
        const loaded_symbol = market_block?.getFieldValue('SYMBOL_LIST');
        if (loaded_symbol && loaded_symbol !== 'na') DBot.symbol = loaded_symbol;

        return { ok: true };
    } catch (error) {
        return {
            ok: false,
            error: (error as Error)?.message || 'The bot could not be loaded. The workspace was not changed.',
        };
    }
};
