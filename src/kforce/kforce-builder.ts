/**
 * K-FORCE · Bot Builder read access.
 *
 * Reads the selected strategy configuration from the real Bot Builder:
 * the Blockly workspace (trade definition, trade options, purchase blocks)
 * and, while the bot is running, the validated trade options of its trade
 * engine. K-FORCE does not change the strategy or its analysis.
 *
 * It also builds the small handle that starts and stops the Bot Builder's
 * normal Run Bot process through the same store methods as the Run button.
 */
import { isKforceBuilderAction, runKforceBuilderAction } from './kforce-bridge';
import type {
    TKforceBuilderStatus,
    TKforceBuilderStrategy,
} from './kforce-types';

type TFieldLike = { getValue?: () => unknown };
type TConnectionLike = {
    targetBlock?: (ordered?: boolean) => TBlockLike | null;
    targetConnection?: { targetBlock?: () => TBlockLike | null } | null;
};
type TInputLike = { name?: string; connection?: TConnectionLike | null };
type TBlockLike = {
    type: string;
    disabled?: boolean;
    getFieldValue?: (name: string) => unknown;
    getField?: (name: string) => TFieldLike | null;
    getInput?: (name: string) => TInputLike | null;
    getChildByType?: (type: string) => TBlockLike | null;
    getDescendants?: (ordered?: boolean) => TBlockLike[];
    getChildren?: (ordered?: boolean) => TBlockLike[];
    isEnabled?: () => boolean;
    inputList?: TInputLike[];
};
type TWorkspaceLike = {
    getTradeDefinitionBlock?: () => TBlockLike | null;
    getTopBlocks?: (ordered?: boolean) => TBlockLike[];
    getAllBlocks?: (ordered?: boolean) => TBlockLike[];
    current_strategy_id?: string;
};
type TBlocklyLike = {
    derivWorkspace?: TWorkspaceLike;
    Blocks?: Record<string, unknown>;
};

export type TKforceTradeEngineLike = {
    store?: { getState?: () => { newTick?: unknown } | undefined };
    tradeOptions?: Record<string, unknown>;
    options?: { symbol?: string };
    symbol?: string;
    getPipSize?: () => number;
};

export type TKforceStoreLike = {
    dbot?: { interpreter?: { bot?: { tradeEngine?: TKforceTradeEngineLike } } | null };
    run_panel?: {
        is_running: boolean;
        is_dialog_open?: boolean;
        dialog_options?: Record<string, unknown>;
        onRunButtonClick: () => unknown;
        onStopBotClick: () => unknown;
    };
    save_modal?: { bot_name?: unknown };
    client?: {
        loginid?: string;
        currency?: string;
        balance?: string | number;
        is_virtual?: boolean;
        is_logged_in?: boolean;
    };
};

export type TKforceBuilderHandle = {
    getStatus: () => TKforceBuilderStatus;
    getStrategy: () => TKforceBuilderStrategy;
    startAnalysis: () => Promise<{ ok: boolean; error?: string }>;
    stopAnalysis: () => Promise<{ ok: boolean }>;
};

const getBlockly = (): TBlocklyLike | undefined =>
    typeof window !== 'undefined' ? (window as unknown as { Blockly?: TBlocklyLike }).Blockly : undefined;

export const getKforceWorkspace = (): TWorkspaceLike | undefined => getBlockly()?.derivWorkspace;

export const getKforceTradeEngine = (root_store?: TKforceStoreLike | null): TKforceTradeEngineLike | null => {
    try {
        return root_store?.dbot?.interpreter?.bot?.tradeEngine ?? null;
    } catch {
        return null;
    }
};

const fieldText = (block: TBlockLike | null | undefined, name: string): string => {
    const value = block?.getFieldValue?.(name);
    return value === undefined || value === null ? '' : String(value);
};

const readNumberInput = (block: TBlockLike, input_name: string): number | null => {
    try {
        const input = block.getInput?.(input_name);
        const target = input?.connection?.targetBlock?.() ?? input?.connection?.targetConnection?.targetBlock?.();
        if (!target) return null;
        const raw = target.getFieldValue?.('NUM');
        if (raw === undefined || raw === null || raw === '') return null;
        const value = Number(raw);
        return Number.isFinite(value) ? value : null;
    } catch {
        return null;
    }
};

const emptyStrategy = (patch: Partial<TKforceBuilderStrategy> = {}): TKforceBuilderStrategy => ({
    ready: false,
    workspace_ready: false,
    error: null,
    name: '',
    symbol: '',
    market: '',
    submarket: '',
    trade_type_category: '',
    trade_type: '',
    direction: '',
    currency: '',
    stake: null,
    duration: null,
    duration_unit: '',
    prediction: null,
    purchase_contract_types: [],
    purchase_block_count: 0,
    live_trade_options: false,
    ...patch,
});

/** Read the strategy that is selected in the real Bot Builder workspace. */
export const readKforceBuilderStrategy = (root_store?: TKforceStoreLike | null): TKforceBuilderStrategy => {
    const workspace = getKforceWorkspace();
    const blockly = getBlockly();
    const workspace_ready = Boolean(workspace && blockly?.Blocks && Object.keys(blockly.Blocks).length > 0);
    if (!workspace || !workspace_ready) {
        return emptyStrategy({ error: 'The Bot Builder workspace is not ready yet.' });
    }
    try {
        const trade_definition =
            workspace.getTradeDefinitionBlock?.() ??
            workspace.getTopBlocks?.(false)?.find(block => block.type === 'trade_definition') ??
            null;
        if (!trade_definition) {
            return emptyStrategy({
                workspace_ready: true,
                error: 'The Bot Builder has no Trade parameters block. Open the Bot Builder and select a strategy.',
            });
        }
        const market_block = trade_definition.getChildByType?.('trade_definition_market') ?? null;
        const trade_type_block = trade_definition.getChildByType?.('trade_definition_tradetype') ?? null;
        const contract_type_block = trade_definition.getChildByType?.('trade_definition_contracttype') ?? null;
        const trade_options_block = trade_definition.getChildByType?.('trade_definition_tradeoptions') ?? null;

        const all_blocks = workspace.getAllBlocks?.(false) ?? [];
        const purchase_blocks = all_blocks.filter(block => block.type === 'purchase' && !block.disabled);
        const purchase_contract_types: string[] = [];
        purchase_blocks.forEach(block => {
            const type = fieldText(block, 'PURCHASE_LIST').trim().toUpperCase();
            if (type && !purchase_contract_types.includes(type)) purchase_contract_types.push(type);
        });

        const engine = getKforceTradeEngine(root_store);
        const live = (engine?.tradeOptions ?? {}) as Record<string, unknown>;
        // Use the engine trade options only while the Bot Builder analysis is
        // running. After a stop the engine keeps the last session's options,
        // which can be stale after the strategy is edited in the workspace.
        const analysis_running = Boolean(root_store?.run_panel?.is_running);
        const has_live = Boolean(analysis_running && engine && engine.tradeOptions && Object.keys(live).length > 0);

        const live_stake = Number(live.amount);
        const live_duration = Number(live.duration);
        const live_prediction = Number(live.prediction);
        const stake = has_live && Number.isFinite(live_stake) ? live_stake : trade_options_block ? readNumberInput(trade_options_block, 'AMOUNT') : null;
        const duration =
            has_live && Number.isFinite(live_duration)
                ? live_duration
                : trade_options_block
                  ? readNumberInput(trade_options_block, 'DURATION')
                  : null;
        const prediction =
            has_live && live.prediction !== undefined && live.prediction !== null && Number.isFinite(live_prediction)
                ? live_prediction
                : trade_options_block
                  ? readNumberInput(trade_options_block, 'PREDICTION')
                  : null;
        const bot_name = root_store?.save_modal?.bot_name;
        const name =
            typeof bot_name === 'string' && bot_name.trim()
                ? bot_name.trim()
                : workspace.current_strategy_id
                  ? `Bot Builder strategy ${String(workspace.current_strategy_id).slice(0, 8)}`
                  : 'Bot Builder strategy';

        const symbol = has_live && live.symbol ? String(live.symbol) : fieldText(market_block, 'SYMBOL_LIST');
        const currency = has_live && live.currency ? String(live.currency).toUpperCase() : '';

        const strategy: TKforceBuilderStrategy = {
            ready: Boolean(symbol && trade_options_block && purchase_blocks.length > 0),
            workspace_ready: true,
            error: null,
            name,
            symbol,
            market: fieldText(market_block, 'MARKET_LIST'),
            submarket: fieldText(market_block, 'SUBMARKET_LIST'),
            trade_type_category: fieldText(trade_type_block, 'TRADETYPECAT_LIST'),
            trade_type: fieldText(trade_type_block, 'TRADETYPE_LIST'),
            direction: fieldText(contract_type_block, 'TYPE_LIST'),
            currency,
            stake,
            duration,
            duration_unit: has_live && live.duration_unit ? String(live.duration_unit) : fieldText(trade_options_block, 'DURATIONTYPE_LIST'),
            prediction,
            purchase_contract_types,
            purchase_block_count: purchase_blocks.length,
            live_trade_options: has_live,
        };
        if (!purchase_blocks.length) {
            strategy.error = 'The selected Bot Builder strategy has no active Purchase block. Add one in the Bot Builder first.';
        } else if (!symbol) {
            strategy.error = 'The Bot Builder strategy has no market selected.';
        } else if (!trade_options_block) {
            strategy.error = 'The Bot Builder strategy has no Trade options block.';
        }
        return strategy;
    } catch (error) {
        return emptyStrategy({
            workspace_ready: true,
            error: `The Bot Builder strategy could not be read: ${error instanceof Error ? error.message : 'unknown error'}`,
        });
    }
};

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

const dialogReason = (store: TKforceStoreLike): string => {
    const options = store.run_panel?.dialog_options ?? {};
    const title = typeof options.title === 'string' ? options.title : '';
    const message = typeof options.message === 'string' ? options.message : '';
    if (title || message) return [title, message].filter(Boolean).join(' — ');
    return 'The Bot Builder did not start. Check the Deriv sign-in and the strategy, then try again.';
};

/**
 * Handle used by the K-FORCE engine to drive the real Bot Builder.
 * It calls the same store methods as the Bot Builder Run and Stop buttons.
 */
export const createKforceBuilderHandle = (root_store: TKforceStoreLike): TKforceBuilderHandle => {
    const getStatus = (): TKforceBuilderStatus => {
        const workspace = getKforceWorkspace();
        const blockly = getBlockly();
        return {
            mounted: Boolean(workspace && blockly?.Blocks && Object.keys(blockly.Blocks).length > 0),
            analysis_running: Boolean(root_store?.run_panel?.is_running),
            engine_ready: Boolean(getKforceTradeEngine(root_store)),
        };
    };

    return {
        getStatus,
        getStrategy: () => readKforceBuilderStrategy(root_store),
        startAnalysis: async () => {
            const store = root_store;
            if (!store?.run_panel) return { ok: false, error: 'The Bot Builder controls are not available.' };
            if (store.run_panel.is_running) {
                return { ok: false, error: 'The Bot Builder is already running with its own execution. Stop it first, then start K-FORCE.' };
            }
            if (!getKforceTradeEngine(store)) {
                return { ok: false, error: 'The Bot Builder engine is not ready yet. Wait for the workspace to finish loading.' };
            }
            try {
                await runKforceBuilderAction(() => store.run_panel?.onRunButtonClick());
            } catch (error) {
                return { ok: false, error: error instanceof Error ? error.message : 'The Bot Builder Run Bot process failed to start.' };
            }
            const started = Date.now();
            while (Date.now() - started < 2500) {
                if (store.run_panel.is_running) return { ok: true };
                if (store.run_panel.is_dialog_open) return { ok: false, error: dialogReason(store) };
                await wait(60);
            }
            if (store.run_panel.is_running) return { ok: true };
            return { ok: false, error: dialogReason(store) };
        },
        stopAnalysis: async () => {
            const store = root_store;
            if (!store?.run_panel) return { ok: true };
            if (!store.run_panel.is_running) return { ok: true };
            try {
                await runKforceBuilderAction(() => store.run_panel?.onStopBotClick());
            } catch {
                // The stop call can throw when the socket is already closed.
            }
            const started = Date.now();
            while (Date.now() - started < 2500) {
                if (!store.run_panel.is_running) return { ok: true };
                await wait(60);
            }
            return { ok: !store.run_panel.is_running };
        },
    };
};

export const isKforceBuilderActionActive = isKforceBuilderAction;
