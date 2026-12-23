/**
 * Deriv Options API (new developer API) connection helpers.
 *
 * The old Deriv WebSocket (ws.derivws.com/websockets/v3) uses an `authorize`
 * message and the field name `symbol`. The new Options WebSocket
 * (api.derivws.com/trading/v1/options/ws/...) authenticates with a one-time
 * password in the connect URL and uses `underlying_symbol` and `pip_size`.
 *
 * The existing trading engine and tools speak the old message format. This
 * module adapts messages in both directions so they can reuse the one shared
 * connection. No token is logged, put in a URL by this app, or saved here.
 */
import { isOAuthDemoAccount, type TDerivOAuthAccount, type TDerivOAuthSession } from './deriv-oauth';

export const DERIV_OPTIONS_API_BASE = 'https://api.derivws.com';
export const DERIV_OPTIONS_WS_PUBLIC = 'wss://api.derivws.com/trading/v1/options/ws/public';
export const DERIV_OPTIONS_HEARTBEAT_MS = 30000;

export class DerivSessionExpiredError extends Error {
    code = 'SESSION_EXPIRED';
    constructor(message = 'Your Deriv session expired. Sign in with Deriv again.') {
        super(message);
        this.name = 'DerivSessionExpiredError';
    }
}

export const buildOtpUrl = (account_id: string, api_base: string = DERIV_OPTIONS_API_BASE): string =>
    `${api_base}/trading/v1/options/accounts/${encodeURIComponent(account_id)}/otp`;

const isTrustedOptionsSocketUrl = (value: unknown): value is string => {
    if (typeof value !== 'string' || !value) return false;
    try {
        const url = new URL(value);
        return (
            url.protocol === 'wss:' &&
            url.hostname === 'api.derivws.com' &&
            url.pathname.startsWith('/trading/v1/options/ws/')
        );
    } catch {
        return false;
    }
};

type TFetch = typeof fetch;

/**
 * Ask Deriv for a fresh one-time-password WebSocket URL for one account.
 * Each OTP URL works once, so call this again before every reconnect.
 * The access token goes only in the Authorization header.
 */
export const requestOtpUrl = async (options: {
    account_id: string;
    access_token: string;
    fetchImpl?: TFetch;
    api_base?: string;
}): Promise<string> => {
    const fetchImpl: TFetch = options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));
    const account_id = (options.account_id ?? '').trim();
    const access_token = (options.access_token ?? '').trim();
    if (!account_id) throw new Error('No Deriv account is selected.');
    if (!access_token) throw new DerivSessionExpiredError();

    let response: Response;
    try {
        response = await fetchImpl(buildOtpUrl(account_id, options.api_base), {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${access_token}`,
                Accept: 'application/json',
            },
            credentials: 'omit',
            cache: 'no-store',
        });
    } catch {
        throw new Error('The app could not reach Deriv to open the trading connection.');
    }

    if (response.status === 401 || response.status === 403) {
        throw new DerivSessionExpiredError();
    }

    if (!response.ok) {
        throw new Error(`Deriv could not open a trading connection (HTTP ${response.status}).`);
    }

    let body: { data?: { url?: unknown } } = {};
    try {
        body = (await response.json()) as { data?: { url?: unknown } };
    } catch {
        body = {};
    }

    const url = body?.data?.url;
    if (!isTrustedOptionsSocketUrl(url)) {
        throw new Error('Deriv returned an unexpected WebSocket address.');
    }
    return url;
};

/**
 * Convert an old-style request to the new Options API format.
 * The proposal message takes `underlying_symbol` and rejects `symbol`.
 * Ticks, ticks_history and contracts_for take the symbol as their own value.
 */
export const normaliseOptionsRequest = <T extends Record<string, unknown>>(input: T): T => {
    if (!input || typeof input !== 'object') return input;
    const request: Record<string, unknown> = { ...input };

    if ('proposal' in request && 'symbol' in request) {
        if (!('underlying_symbol' in request)) request.underlying_symbol = request.symbol;
        delete request.symbol;
    }

    if (request.parameters && typeof request.parameters === 'object') {
        const parameters: Record<string, unknown> = { ...(request.parameters as Record<string, unknown>) };
        if ('symbol' in parameters && !('underlying_symbol' in parameters)) {
            parameters.underlying_symbol = parameters.symbol;
            delete parameters.symbol;
        }
        request.parameters = parameters;
    }

    // The new balance stream reads the account of the socket only.
    if ('balance' in request && 'account' in request) {
        delete request.account;
    }

    return request as T;
};

const MARKET_LABELS: Record<string, string> = {
    synthetic_index: 'Synthetic Indices',
    forex: 'Forex',
    indices: 'Stock Indices',
    commodities: 'Commodities',
    cryptocurrency: 'Cryptocurrencies',
    stocks: 'Stocks',
};

const SUBMARKET_LABELS: Record<string, string> = {
    random_index: 'Continuous Indices',
    random_index_1s: 'Continuous Indices (1s)',
    crash_index: 'Crash/Boom Indices',
    step_index: 'Step Indices',
    jump_index: 'Jump Indices',
    range_index: 'Range Break Indices',
    major_pairs: 'Major Pairs',
    minor_pairs: 'Minor Pairs',
    forex: 'Forex',
    metals: 'Metals',
    energies: 'Energies',
    commodities: 'Commodities',
    synthetics: 'Synthetic Indices',
};

const titleCase = (value: string): string =>
    value
        .replace(/_/g, ' ')
        .replace(/\b\w/g, letter => letter.toUpperCase());

const boolFlag = (value: unknown): boolean => value === true || value === 1;

export const cleanMarketDisplayName = (name: unknown, symbol: unknown): string => {
    const text = typeof name === 'string' ? name.trim() : '';
    const code = typeof symbol === 'string' ? symbol.trim() : '';
    if (!code || !text) return text || code;
    if (text.length > code.length && text.toLowerCase().endsWith(code.toLowerCase())) {
        const stripped = text.slice(0, -code.length).trim();
        if (stripped) return stripped;
    }
    return text;
};

const normaliseSymbol = (item: unknown): unknown => {
    if (!item || typeof item !== 'object') return item;
    const record = item as Record<string, unknown>;
    const market = String(record.market ?? '');
    const submarket = String(record.submarket ?? '');
    const symbol = record.symbol ?? record.underlying_symbol;
    return {
        ...record,
        symbol,
        display_name: cleanMarketDisplayName(record.display_name ?? record.underlying_symbol_name, symbol),
        pip: record.pip ?? record.pip_size,
        market_display_name: record.market_display_name ?? (MARKET_LABELS[market] ?? titleCase(market)),
        submarket_display_name:
            record.submarket_display_name ?? (SUBMARKET_LABELS[submarket] ?? titleCase(submarket)),
        subgroup_display_name:
            record.subgroup_display_name ?? (record.subgroup ? titleCase(String(record.subgroup)) : ''),
        exchange_is_open: boolFlag(record.exchange_is_open) ? 1 : 0,
        is_trading_suspended: boolFlag(record.is_trading_suspended) ? 1 : 0,
    };
};

const normaliseProposal = (proposal: unknown, echo: Record<string, unknown> | undefined): unknown => {
    if (!proposal || typeof proposal !== 'object') return proposal;
    const record = proposal as Record<string, unknown>;
    return {
        ...record,
        contract_type: record.contract_type ?? echo?.contract_type,
        symbol: record.symbol ?? echo?.underlying_symbol ?? echo?.symbol,
        passthrough: record.passthrough ?? echo?.passthrough,
    };
};

const normaliseOpenContract = (contract: unknown): unknown => {
    if (!contract || typeof contract !== 'object') return contract;
    const record = contract as Record<string, unknown>;
    const loginid = record.loginid ?? record.account_id;
    return {
        ...record,
        symbol: record.symbol ?? record.underlying_symbol,
        loginid: loginid === undefined || loginid === null ? record.loginid : String(loginid),
        entry_tick: record.entry_tick ?? record.entry_spot,
        exit_tick: record.exit_tick ?? record.exit_spot,
        is_sold: boolFlag(record.is_sold),
        is_expired: boolFlag(record.is_expired),
        is_valid_to_sell: boolFlag(record.is_valid_to_sell),
        is_valid_to_cancel: boolFlag(record.is_valid_to_cancel),
    };
};

/**
 * The new API returns contract_category but not the legacy barrier_category.
 * The existing bot engine filters trade types by barrier_category, so map the
 * category names that the engine already uses.
 */
const BARRIER_CATEGORY_BY_CONTRACT_CATEGORY: Record<string, string> = {
    callput: 'euro_atm',
    callputequal: 'euro_atm',
    higherlower: 'euro_non_atm',
    callputspread: 'euro_non_atm',
    endsinout: 'euro_non_atm',
    staysinout: 'american',
    touchnotouch: 'american',
    highlowticks: 'american',
    runs: 'american',
    multiplier: 'american',
    digits: 'non_financial',
    asian: 'asian',
    reset: 'reset',
    lookback: 'lookback',
    accumulator: 'accumulator',
};

const normaliseContractFor = (contract: unknown): unknown => {
    if (!contract || typeof contract !== 'object') return contract;
    const record = contract as Record<string, unknown>;
    const contract_category = String(record.contract_category ?? '');
    return {
        ...record,
        symbol: record.symbol ?? record.underlying_symbol,
        barrier_category:
            record.barrier_category ?? BARRIER_CATEGORY_BY_CONTRACT_CATEGORY[contract_category] ?? 'euro_atm',
        start_type: record.start_type ?? 'spot',
    };
};

const normaliseTradingTimesSymbol = (symbol: unknown): unknown => {
    if (!symbol || typeof symbol !== 'object') return symbol;
    const record = symbol as Record<string, unknown>;
    return {
        ...record,
        symbol: record.symbol ?? record.underlying_symbol,
        // The chart library expects these arrays on every symbol.
        events: Array.isArray(record.events) ? record.events : [],
        trading_days: Array.isArray(record.trading_days) ? record.trading_days : [],
    };
};

const normaliseTradingTimes = (value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    const trading_times = value as { markets?: unknown };
    if (!Array.isArray(trading_times.markets)) return value;
    return {
        ...trading_times,
        markets: trading_times.markets.map((market: unknown) => {
            if (!market || typeof market !== 'object') return market;
            const market_record = market as { submarkets?: unknown };
            if (!Array.isArray(market_record.submarkets)) return market;
            return {
                ...market_record,
                submarkets: market_record.submarkets.map((submarket: unknown) => {
                    if (!submarket || typeof submarket !== 'object') return submarket;
                    const submarket_record = submarket as { symbols?: unknown };
                    if (!Array.isArray(submarket_record.symbols)) return submarket;
                    return {
                        ...submarket_record,
                        symbols: submarket_record.symbols.map(normaliseTradingTimesSymbol),
                    };
                }),
            };
        }),
    };
};

const normaliseTransaction = (transaction: unknown): unknown => {
    if (!transaction || typeof transaction !== 'object') return transaction;
    const record = transaction as Record<string, unknown>;
    return {
        ...record,
        symbol: record.symbol ?? record.underlying_symbol,
    };
};

/**
 * Convert a new Options API message to the old shape that the existing app
 * reads. It never adds prices, balances or results; it only renames fields
 * and turns 0/1 flags into true/false.
 */
export const normaliseOptionsResponse = <T>(input: T): T => {
    if (!input || typeof input !== 'object') return input;
    const message: Record<string, unknown> = { ...(input as Record<string, unknown>) };
    const echo = message.echo_req as Record<string, unknown> | undefined;

    switch (message.msg_type) {
        case 'active_symbols':
            if (Array.isArray(message.active_symbols)) {
                message.active_symbols = message.active_symbols.map(normaliseSymbol);
            }
            break;
        case 'history':
        case 'candles':
            if (message.pip === undefined && message.pip_size !== undefined) message.pip = message.pip_size;
            break;
        case 'contracts_for':
            if (message.contracts_for && typeof message.contracts_for === 'object') {
                const contracts = message.contracts_for as { available?: unknown };
                message.contracts_for = {
                    ...contracts,
                    available: Array.isArray(contracts.available)
                        ? contracts.available.map(normaliseContractFor)
                        : contracts.available,
                };
            }
            break;
        case 'proposal':
            message.proposal = normaliseProposal(message.proposal, echo);
            if (message.passthrough === undefined && echo?.passthrough !== undefined) {
                message.passthrough = echo.passthrough;
            }
            break;
        case 'trading_times':
            message.trading_times = normaliseTradingTimes(message.trading_times);
            break;
        case 'proposal_open_contract':
            message.proposal_open_contract = normaliseOpenContract(message.proposal_open_contract);
            break;
        case 'portfolio': {
            // The new Options API portfolio uses underlying_symbol. The
            // purchase reconciliation matches contracts on symbol.
            const portfolio = message.portfolio as { contracts?: unknown } | undefined;
            if (portfolio && Array.isArray(portfolio.contracts)) {
                message.portfolio = {
                    ...portfolio,
                    contracts: portfolio.contracts.map(item => {
                        if (!item || typeof item !== 'object') return item;
                        const record = item as Record<string, unknown>;
                        return record.symbol === undefined && record.underlying_symbol !== undefined
                            ? { ...record, symbol: record.underlying_symbol }
                            : record;
                    }),
                };
            }
            break;
        }
        case 'transaction':
            message.transaction = normaliseTransaction(message.transaction);
            break;
        default:
            break;
    }

    return message as T;
};

/**
 * Wrap a native WebSocket so requests and responses are adapted for the
 * Options API. DerivAPIBasic reads `onopen`, `onmessage`, `readyState`, sends
 * JSON strings and closes the socket; the app also listens to open/close.
 */
export type TOptionsSocket = {
    readonly readyState: number;
    send: (data: string) => void;
    close: () => void;
    addEventListener: (type: string, callback: (event: unknown) => void) => void;
    removeEventListener: (type: string, callback: (event: unknown) => void) => void;
    onopen: ((event: unknown) => void) | null;
    onmessage: ((event: unknown) => void) | null;
    onerror: ((event: unknown) => void) | null;
    onclose: ((event: unknown) => void) | null;
};

export const createOptionsSocket = (raw: WebSocket): TOptionsSocket => {
    const listeners: Record<string, Set<(event: unknown) => void>> = {
        open: new Set(),
        close: new Set(),
        error: new Set(),
        message: new Set(),
    };
    const handlers: Record<string, ((event: unknown) => void) | null> = {
        open: null,
        close: null,
        error: null,
        message: null,
    };

    const dispatch = (type: string, event: unknown) => {
        const handler = handlers[type];
        if (handler) handler(event);
        listeners[type]?.forEach(callback => callback(event));
    };

    raw.addEventListener('open', event => dispatch('open', event));
    raw.addEventListener('close', event => dispatch('close', event));
    raw.addEventListener('error', event => dispatch('error', event));
    raw.addEventListener('message', (event: { data?: unknown }) => {
        let data = event?.data;
        try {
            if (typeof data === 'string') {
                data = JSON.stringify(normaliseOptionsResponse(JSON.parse(data)));
            }
        } catch {
            // Keep the original message when it is not JSON.
        }
        dispatch('message', { data });
    });

    const socket: TOptionsSocket = {
        get readyState() {
            return raw.readyState;
        },
        send(data: string) {
            let outgoing = data;
            try {
                if (typeof data === 'string') {
                    outgoing = JSON.stringify(normaliseOptionsRequest(JSON.parse(data)));
                }
            } catch {
                // Send the original payload when it is not JSON.
            }
            raw.send(outgoing);
        },
        close() {
            raw.close();
        },
        addEventListener(type, callback) {
            listeners[type]?.add(callback);
        },
        removeEventListener(type, callback) {
            listeners[type]?.delete(callback);
        },
        get onopen() {
            return handlers.open;
        },
        set onopen(handler) {
            handlers.open = handler;
        },
        get onmessage() {
            return handlers.message;
        },
        set onmessage(handler) {
            handlers.message = handler;
        },
        get onerror() {
            return handlers.error;
        },
        set onerror(handler) {
            handlers.error = handler;
        },
        get onclose() {
            return handlers.close;
        },
        set onclose(handler) {
            handlers.close = handler;
        },
    };

    return socket;
};

/**
 * Map the real OAuth account list to the account list shape that the app
 * stores use. The legacy `token` field stays empty: the OAuth token is never
 * copied into the app store or localStorage.
 */
export const buildOAuthAccountList = (session: TDerivOAuthSession) =>
    session.accounts.map(account => ({
        loginid: account.account_id,
        token: '',
        currency: account.currency,
        is_virtual: isOAuthDemoAccount(account) ? 1 : 0,
        account_category: 'trading',
        landing_company_name: '',
        is_disabled: 0,
        account_type: account.account_type,
        group: account.group,
        status: account.status,
        balance: account.balance,
    }));

export const buildOAuthAuthData = (session: TDerivOAuthSession) => {
    const account_list = buildOAuthAccountList(session);
    const active =
        account_list.find(account => account.loginid === session.active_account_id) ?? account_list[0];
    return {
        account_list,
        balance: active?.balance ?? 0,
        country: '',
        currency: active?.currency ?? 'USD',
        email: '',
        fullname: '',
        is_virtual: active?.is_virtual ?? 1,
        landing_company_fullname: '',
        landing_company_name: '',
        linked_to: [] as [],
        local_currencies: {},
        loginid: active?.loginid ?? '',
        preferred_language: '',
        scopes: [] as string[],
        upgradeable_landing_companies: [] as string[],
        user_id: 0,
    };
};

/** Balance map built from the real REST account list of this session. */
export const buildOAuthAllAccountsBalance = (session: TDerivOAuthSession) => {
    const accounts: Record<string, { balance: number; currency: string; loginid: string; id: string }> = {};
    session.accounts.forEach(account => {
        accounts[account.account_id] = {
            balance: Number(account.balance),
            currency: account.currency,
            loginid: account.account_id,
            id: account.account_id,
        };
    });
    const active = accounts[session.active_account_id] ?? Object.values(accounts)[0];
    return {
        balance: active?.balance ?? 0,
        currency: active?.currency ?? 'USD',
        loginid: active?.loginid ?? '',
        accounts,
    } as {
        balance: number;
        currency: string;
        loginid: string;
        accounts: typeof accounts;
        [key: string]: unknown;
    };
};

/** Currency list for UI checks. It holds no token. */
export const buildOAuthClientAccounts = (session: TDerivOAuthSession) => {
    const result: Record<string, { loginid: string; currency: string; is_virtual: number; account_type: string }> =
        {};
    session.accounts.forEach(account => {
        result[account.account_id] = {
            loginid: account.account_id,
            currency: account.currency,
            is_virtual: isOAuthDemoAccount(account) ? 1 : 0,
            account_type: account.account_type,
        };
    });
    return result;
};

export type TOAuthAccountSummary = TDerivOAuthAccount;
