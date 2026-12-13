/**
 * Small typed access point for the global Blockly instance.
 * The Deriv Blockly build adds properties that the base typings do not include.
 */
type TBlocklyXml = {
    workspaceToDom: (workspace: unknown) => Element;
    domToPrettyText: (element: Element) => string;
};

export type TBotBlockly = {
    derivWorkspace?: {
        getTopBlocks: (ordered?: boolean) => unknown[];
        asyncClear: () => void;
        clearUndo?: () => void;
    };
    Xml?: TBlocklyXml;
    Blocks?: Record<string, unknown>;
    svgResize?: (workspace?: unknown) => void;
};

export const getBotBlockly = (): TBotBlockly | undefined =>
    (window as unknown as { Blockly?: TBotBlockly }).Blockly;
