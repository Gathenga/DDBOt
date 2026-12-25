import { formatFileSize, MAX_XML_FILE_SIZE, normaliseLegacyBotXml, validateBotXml } from '../xml-validator';

const KNOWN = [
    'trade_definition',
    'trade_definition_tradetype',
    'trade_definition_tradeoptions',
    'before_purchase',
    'purchase',
    'after_purchase',
    'trade_again',
];

const validXml = `<?xml version="1.0" encoding="UTF-8"?>
<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true" collection="false">
  <block type="trade_definition" id="a" x="0" y="0">
    <statement name="TRADE_OPTIONS">
      <block type="trade_definition_tradetype" id="b">
        <field name="TRADETYPE_LIST">risefall</field>
      </block>
    </statement>
  </block>
  <block type="before_purchase" id="c"><statement name="PURCHASE_LIST">
    <block type="purchase" id="d"><field name="PURCHASE_LIST">CALL</field></block>
  </statement></block>
</xml>`;

const makeFile = (text: string, name = 'bot.xml', size = text.length) => ({ name, size, text });

describe('validateBotXml', () => {
    it('accepts a valid Deriv bot file', () => {
        const result = validateBotXml(makeFile(validXml), KNOWN);
        expect(result.ok).toBe(true);
        expect(result.errors).toHaveLength(0);
        expect(result.block_count).toBe(4);
        expect(result.top_level_blocks).toBe(2);
        expect(result.contract_types).toContain('Rise/Fall');
        expect(result.unsupported_blocks).toHaveLength(0);
        expect(result.bot_name).toBe('bot');
        expect(result.is_dbot).toBe(true);
    });

    it('rejects a file that is not XML', () => {
        const result = validateBotXml(makeFile('this is not xml'), KNOWN);
        expect(result.ok).toBe(false);
        expect(result.errors[0]).toMatch(/not valid XML/);
    });

    it('rejects a file with an unknown root element', () => {
        const result = validateBotXml(makeFile('<root><block type="purchase"/></root>'), KNOWN);
        expect(result.ok).toBe(false);
        expect(result.errors[0]).toMatch(/root element/);
    });

    it('reports unsupported blocks and blocks the import', () => {
        const result = validateBotXml(
            makeFile(validXml.replace('type="purchase"', 'type="unknown_trade_block"')),
            KNOWN
        );
        expect(result.ok).toBe(false);
        expect(result.unsupported_blocks).toEqual(['unknown_trade_block']);
        expect(result.errors[0]).toMatch(/does not have/);
    });

    it('rejects external entities and scripts', () => {
        expect(
            validateBotXml(makeFile('<!DOCTYPE xml [<!ENTITY xxe "x">]><xml><block type="purchase"/></xml>'), KNOWN).ok
        ).toBe(false);
        expect(validateBotXml(makeFile('<xml><script>alert(1)</script><block type="purchase"/></xml>'), KNOWN).ok).toBe(
            false
        );
    });

    it('rejects empty and oversize files', () => {
        expect(validateBotXml(makeFile('', 'bot.xml', 0), KNOWN).ok).toBe(false);
        expect(validateBotXml(makeFile('<xml/>', 'big.xml', MAX_XML_FILE_SIZE + 1), KNOWN).ok).toBe(false);
    });

    it('reports a file with no blocks', () => {
        const result = validateBotXml(makeFile('<xml is_dbot="true"></xml>'), KNOWN);
        expect(result.ok).toBe(false);
        expect(result.errors[0]).toMatch(/does not contain any blocks/);
    });

    it('warns when the file is not marked as DBot and has no trade block', () => {
        const result = validateBotXml(makeFile('<xml><block type="purchase"/></xml>'), KNOWN);
        expect(result.ok).toBe(true);
        expect(result.warnings.join(' ')).toMatch(/not marked/);
        expect(result.warnings.join(' ')).toMatch(/No trade definition/);
    });

    it('maps legacy block names to compatible blocks', () => {
        const legacy =
            '<xml><block type="apollo_purchase"/><block type="btnotify"/><block type="set_tp"/><block type="set_sl"/></xml>';
        const cleaned = normaliseLegacyBotXml(legacy);
        expect(cleaned).toContain('type="purchase"');
        expect(cleaned).toContain('type="notify"');
        expect(cleaned.match(/type="useless_block"/g)).toHaveLength(2);
        expect(normaliseLegacyBotXml('<block collapsed="true" type="btnotify"></block>')).toContain('type="notify"');
    });

    it('turns legacy stake and duration fields into value inputs', () => {
        const legacy =
            '<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true"><block type="trade_definition_tradeoptions"><field name="DURATIONTYPE_LIST">t</field><field name="DURATION">5</field><field name="AMOUNT">2</field></block></xml>';
        const cleaned = normaliseLegacyBotXml(legacy);
        const document = new DOMParser().parseFromString(cleaned, 'application/xml');
        const block = document.getElementsByTagName('block')[0];
        expect(block.querySelector('field[name="AMOUNT"]')).toBeNull();
        expect(block.querySelector('field[name="DURATION"]')).toBeNull();
        expect(
            block.querySelector('value[name="AMOUNT"] shadow[type="math_number_positive"] field[name="NUM"]')
                ?.textContent
        ).toBe('2');
        expect(
            block.querySelector('value[name="DURATION"] shadow[type="math_number_positive"] field[name="NUM"]')
                ?.textContent
        ).toBe('5');
    });

    it('renames legacy market and trade type field values', () => {
        const legacy =
            '<xml><block type="trade_definition_market"><field name="MARKET_LIST">volidx</field></block><block type="trade_definition_tradetype"><field name="TRADETYPECAT_LIST">endsinout</field><field name="TRADETYPE_LIST">risefall</field></block></xml>';
        const cleaned = normaliseLegacyBotXml(legacy);
        expect(cleaned).toContain('<field name="MARKET_LIST">synthetic_index</field>');
        expect(cleaned).toContain('<field name="TRADETYPECAT_LIST">inout</field>');
        expect(cleaned).toContain('<field name="TRADETYPE_LIST">callput</field>');
    });

    it('moves trade options chained in the trade parameters into the Trade options input', () => {
        const legacy =
            '<xml xmlns="https://developers.google.com/blockly/xml"><block type="trade_definition"><statement name="TRADE_OPTIONS"><block type="trade_definition_contracttype"><next><block type="trade_definition_tradeoptions"><field name="DURATIONTYPE_LIST">t</field><field name="DURATION">5</field><field name="AMOUNT">1</field></block></next></block></statement></block></xml>';
        const cleaned = normaliseLegacyBotXml(legacy);
        const document = new DOMParser().parseFromString(cleaned, 'application/xml');
        const trade_definition = document.querySelector('block[type="trade_definition"]');
        const submarket = trade_definition?.querySelector(':scope > statement[name="SUBMARKET"]');
        expect(submarket?.querySelector('block[type="trade_definition_tradeoptions"]')).not.toBeNull();
        const trade_options = document.querySelector('statement[name="TRADE_OPTIONS"]');
        expect(trade_options?.querySelector('block[type="trade_definition_tradeoptions"]')).toBeNull();
        expect(trade_options?.querySelector('next')).toBeNull();
    });

    it('keeps trade options already in the Trade options input unchanged', () => {
        const modern =
            '<xml xmlns="https://developers.google.com/blockly/xml"><block type="trade_definition"><statement name="SUBMARKET"><block type="trade_definition_tradeoptions"></block></statement></block></xml>';
        expect(normaliseLegacyBotXml(modern)).toBe(modern);
    });

    it('keeps modern stake and duration value inputs unchanged', () => {
        const modern =
            '<xml xmlns="https://developers.google.com/blockly/xml" is_dbot="true"><block type="trade_definition_tradeoptions"><value name="AMOUNT"><shadow type="math_number_positive"><field name="NUM">1</field></shadow></value><value name="DURATION"><shadow type="math_number_positive"><field name="NUM">3</field></shadow></value><field name="AMOUNT">9</field></block></xml>';
        const cleaned = normaliseLegacyBotXml(modern);
        expect(cleaned).toBe(modern);
    });

    it('formats file sizes', () => {
        expect(formatFileSize(900)).toBe('900 B');
        expect(formatFileSize(2048)).toBe('2.0 KB');
        expect(formatFileSize(2 * 1024 * 1024)).toBe('2.0 MB');
    });
});
