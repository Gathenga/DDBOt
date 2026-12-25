export const MAX_XML_FILE_SIZE = 2 * 1024 * 1024;

export type TBotXmlValidation = {
    ok: boolean;
    errors: string[];
    warnings: string[];
    file_name: string;
    file_size: number;
    bot_name: string;
    block_count: number;
    top_level_blocks: number;
    contract_types: string[];
    supported_blocks: string[];
    unsupported_blocks: string[];
    is_dbot: boolean;
    is_collection: boolean;
    has_remote_loader: boolean;
};

export type TBotXmlFile = {
    name: string;
    size: number;
    text: string;
};

const CONTRACT_LABELS: Record<string, string> = {
    accumulator: 'Accumulator',
    asian: 'Asian',
    callputspread: 'Call/Put Spread',
    digits: 'Digits',
    highlowticks: 'High/Low Ticks',
    higherlower: 'Higher/Lower',
    inout: 'In/Out',
    lookback: 'Lookback',
    multiplier: 'Multiplier',
    onlyups: 'Only Ups',
    risefall: 'Rise/Fall',
    runhigh: 'Run High',
    runlow: 'Run Low',
    touchnotouch: 'Touch/Notouch',
    turbos: 'Turbos',
    vanillas: 'Vanillas',
};

const LEGACY_BLOCK_ALIASES: Record<string, string> = {
    apollo_purchase: 'purchase',
    btnotify: 'notify',
    set_tp: 'useless_block',
    set_sl: 'useless_block',
};

const LEGACY_TRADE_OPTION_FIELDS = ['AMOUNT', 'DURATION'];

const LEGACY_FIELD_VALUES: Record<string, Record<string, string>> = {
    MARKET_LIST: { volidx: 'synthetic_index' },
    TRADETYPECAT_LIST: { endsinout: 'inout', staysinout: 'inout', callputequal: 'callput' },
    TRADETYPE_LIST: { risefall: 'callput', risefallequals: 'callputequal' },
};

/**
 * Old bots stored stake and duration as plain fields on the trade options
 * block. The current block reads value inputs, so those bots loaded with a
 * blank stake and duration and could not trade. Add a value block for each
 * old field when the modern value input is missing. Nothing is changed when
 * the modern input already exists.
 */
const migrateLegacyTradeOptions = (xml: string): string => {
    if (typeof DOMParser === 'undefined' || typeof XMLSerializer === 'undefined') return xml;
    try {
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        if (document.getElementsByTagName('parsererror').length > 0) return xml;
        let changed = false;

        // Rename old field values (for example risefall to callput) so the
        // current drop-downs and code generator recognise them.
        Object.keys(LEGACY_FIELD_VALUES).forEach(field_name => {
            Array.from(document.getElementsByTagName('field'))
                .filter(field => field.getAttribute('name') === field_name)
                .forEach(field => {
                    const current = (field.textContent ?? '').trim();
                    const replacement = LEGACY_FIELD_VALUES[field_name][current];
                    if (!replacement) return;
                    field.textContent = replacement;
                    changed = true;
                });
        });

        Array.from(document.getElementsByTagName('block'))
            .filter(block => block.getAttribute('type') === 'trade_definition_tradeoptions')
            .forEach(block => {
                const children = Array.from(block.children);
                LEGACY_TRADE_OPTION_FIELDS.forEach(name => {
                    const has_value = children.some(
                        child => child.tagName.toLowerCase() === 'value' && child.getAttribute('name') === name
                    );
                    if (has_value) return;
                    const field = children.find(
                        child => child.tagName.toLowerCase() === 'field' && child.getAttribute('name') === name
                    );
                    if (!field) return;
                    const value = (field.textContent ?? '').trim();
                    if (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0) return;

                    const namespace = field.namespaceURI;
                    const value_node = document.createElementNS(namespace, 'value');
                    value_node.setAttribute('name', name);
                    const shadow = document.createElementNS(namespace, 'shadow');
                    shadow.setAttribute('type', 'math_number_positive');
                    const number_field = document.createElementNS(namespace, 'field');
                    number_field.setAttribute('name', 'NUM');
                    number_field.textContent = value;
                    shadow.appendChild(number_field);
                    value_node.appendChild(shadow);
                    block.replaceChild(value_node, field);
                    changed = true;
                });
            });

        // Some old bots put the trade options block at the end of the trade
        // parameters chain instead of the "Trade options" input. The current
        // builder only reads the "Trade options" input, so the bot starts but
        // never buys. Move the block when that input is missing.
        Array.from(document.getElementsByTagName('block'))
            .filter(block => block.getAttribute('type') === 'trade_definition')
            .forEach(trade_definition => {
                const has_submarket = Array.from(trade_definition.children).some(
                    child => child.tagName.toLowerCase() === 'statement' && child.getAttribute('name') === 'SUBMARKET'
                );
                if (has_submarket) return;
                const trade_options = Array.from(trade_definition.getElementsByTagName('block')).find(
                    block => block.getAttribute('type') === 'trade_definition_tradeoptions'
                );
                if (!trade_options) return;
                const parent = trade_options.parentNode as Element | null;
                if (!parent) return;
                if (parent.tagName.toLowerCase() === 'next' && parent.parentNode) {
                    parent.parentNode.removeChild(parent);
                } else {
                    parent.removeChild(trade_options);
                }
                const namespace = trade_definition.namespaceURI;
                const statement = document.createElementNS(namespace, 'statement');
                statement.setAttribute('name', 'SUBMARKET');
                statement.appendChild(trade_options);
                trade_definition.appendChild(statement);
                changed = true;
            });

        return changed ? new XMLSerializer().serializeToString(document) : xml;
    } catch {
        return xml;
    }
};

export const normaliseLegacyBotXml = (xml: string): string => {
    const with_aliases = xml.replace(
        /(<block\b[^>]*\btype=)(["'])(apollo_purchase|btnotify|set_tp|set_sl)\2/g,
        (_match, prefix: string, quote: string, type: string) =>
            `${prefix}${quote}${LEGACY_BLOCK_ALIASES[type] ?? type}${quote}`
    );
    return migrateLegacyTradeOptions(with_aliases);
};

const titleize = (value: string) =>
    value
        .replace(/[_-]+/g, ' ')
        .trim()
        .replace(/\b\w/g, letter => letter.toUpperCase());

export const formatFileSize = (bytes: number): string => {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const failure = (file: TBotXmlFile, message: string): TBotXmlValidation => ({
    ok: false,
    errors: [message],
    warnings: [],
    file_name: file.name,
    file_size: file.size,
    bot_name: file.name.replace(/\.[^/.]+$/, ''),
    block_count: 0,
    top_level_blocks: 0,
    contract_types: [],
    supported_blocks: [],
    unsupported_blocks: [],
    is_dbot: false,
    is_collection: false,
    has_remote_loader: false,
});

export const validateBotXml = (file: TBotXmlFile, known_block_types: string[]): TBotXmlValidation => {
    if (!file.name) return failure(file, 'Select a file first.');
    if (!Number.isFinite(file.size) || file.size === 0) return failure(file, 'The file is empty.');
    if (file.size > MAX_XML_FILE_SIZE) {
        return failure(file, `The file is too large. The maximum size is ${formatFileSize(MAX_XML_FILE_SIZE)}.`);
    }
    if (/<!\s*(DOCTYPE|ENTITY)/i.test(file.text)) {
        return failure(file, 'External entities are not allowed in bot files.');
    }
    if (/<script[\s>]/i.test(file.text)) {
        return failure(file, 'The file contains a script. Scripts are not allowed in bot files.');
    }

    let document: Document;
    try {
        document = new DOMParser().parseFromString(file.text, 'application/xml');
    } catch {
        return failure(file, 'The file is not valid XML.');
    }

    if (document.getElementsByTagName('parsererror').length > 0) {
        return failure(file, 'The file is not valid XML.');
    }

    const root = document.documentElement;
    if (!root || root.tagName.toLowerCase() !== 'xml') {
        return failure(file, 'This is not a Deriv bot file. The root element must be <xml>.');
    }

    const block_nodes = Array.from(document.getElementsByTagName('block'));
    if (block_nodes.length === 0) {
        return failure(file, 'The file does not contain any blocks.');
    }

    const known = new Set(known_block_types);
    const all_types = Array.from(
        new Set(block_nodes.map(block => block.getAttribute('type') ?? '').filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));
    const unsupported_blocks = all_types.filter(type => !known.has(type));
    const supported_blocks = all_types.filter(type => known.has(type));

    const contract_types = new Set<string>();
    block_nodes.forEach(block => {
        const type = block.getAttribute('type') ?? '';
        if (type === 'trade_definition_multiplier') contract_types.add('Multiplier');
        if (type === 'trade_definition_accumulator') contract_types.add('Accumulator');
        Array.from(block.getElementsByTagName('field')).forEach(field => {
            if (/TRADETYPE|CONTRACT_TYPE/i.test(field.getAttribute('name') ?? '')) {
                const value = (field.textContent ?? '').trim();
                if (value) contract_types.add(CONTRACT_LABELS[value.toLowerCase()] ?? titleize(value));
            }
        });
    });

    const errors: string[] = [];
    const warnings: string[] = [];
    if (unsupported_blocks.length > 0) {
        errors.push(
            `This build does not have ${unsupported_blocks.length} block type${
                unsupported_blocks.length === 1 ? '' : 's'
            } used by the file. Import is blocked so blocks are not removed.`
        );
    }

    const has_remote_loader = all_types.includes('loader');
    const is_dbot = root.getAttribute('is_dbot') === 'true';
    const is_collection = root.getAttribute('collection') === 'true';

    if (!is_dbot) warnings.push('This file is not marked as a Deriv DBot file. Compatible blocks are checked.');
    if (has_remote_loader) warnings.push('This bot loads more blocks from an external URL when it runs.');
    if (!all_types.some(type => type.startsWith('trade_definition'))) {
        warnings.push('No trade definition block was found. This bot may not run.');
    }
    if (is_collection) warnings.push('This file is a collection of blocks, not a single bot.');

    const bot_name = root.getAttribute('name')?.trim() || file.name.replace(/\.[^/.]+$/, '');

    return {
        ok: errors.length === 0,
        errors,
        warnings,
        file_name: file.name,
        file_size: file.size,
        bot_name,
        block_count: block_nodes.length,
        top_level_blocks: Array.from(root.children).filter(child => child.tagName.toLowerCase() === 'block').length,
        contract_types: Array.from(contract_types).sort(),
        supported_blocks,
        unsupported_blocks,
        is_dbot,
        is_collection,
        has_remote_loader,
    };
};
