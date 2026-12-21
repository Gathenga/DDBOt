/* global globalThis */
/**
 * Minimal server-side Deriv API client.
 *
 * Public market data (symbols, historical ticks, contract availability and
 * payout quotes) uses Deriv's official WebSocket API with the public app id.
 * Account verification uses Deriv's REST accounts endpoint with the user's
 * OAuth access token in the Authorization header. Tokens are never logged.
 */

export const DERIV_PUBLIC_APP_ID = '1089';
export const DERIV_WS_URL = 'wss://api.derivws.com/trading/v1/options/ws/public';
export const DERIV_REST_ACCOUNTS = 'https://api.derivws.com/trading/v1/options/accounts';

export class DerivApiError extends Error {
    constructor(message, code = 'DERIV_API_ERROR') {
        super(message);
        this.name = 'DerivApiError';
        this.code = code;
    }
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Open a WebSocket with the standard constructor and wait until it is open. */
const directSocket = url =>
    new Promise((resolve, reject) => {
        let ws;
        try {
            ws = new globalThis.WebSocket(url);
        } catch (error) {
            reject(new DerivApiError(error?.message || 'Could not open a WebSocket to Deriv.', 'DERIV_SOCKET_FAILED'));
            return;
        }
        let settled = false;
        const timer = setTimeout(() => done(false, new DerivApiError('Deriv connection timed out.', 'DERIV_TIMEOUT')), 7000);
        function done(ok, value) {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (ok) {
                resolve(value);
                return;
            }
            try {
                ws.close();
            } catch {
                // Ignore a socket that is already closed.
            }
            reject(value);
        }
        if (typeof ws.addEventListener === 'function') {
            ws.addEventListener('open', () => done(true, ws));
            ws.addEventListener('error', () => done(false, new DerivApiError('The Deriv connection failed.', 'DERIV_SOCKET_ERROR')));
            ws.addEventListener('close', () => done(false, new DerivApiError('Deriv closed the connection before answering.', 'DERIV_CONNECTION_CLOSED')));
        } else if (typeof ws.on === 'function') {
            ws.on('open', () => done(true, ws));
            ws.on('error', () => done(false, new DerivApiError('The Deriv connection failed.', 'DERIV_SOCKET_ERROR')));
        } else {
            done(false, new DerivApiError('Unsupported socket.', 'DERIV_SOCKET_ERROR'));
        }
    });

const workerSocketUpgrade = async url => {
    // Cloudflare Workers can open an outbound WebSocket with fetch() on the
    // https:// form of the URL and the Upgrade header. The response carries
    // webSocket. The public Deriv gateway is shared, so retry a 429 briefly.
    const hosts = [url];
    try {
        const parsed = new URL(url);
        if (parsed.hostname === 'ws.derivws.com') {
            parsed.hostname = 'ws.binaryws.com';
            hosts.push(parsed.toString());
        }
    } catch {
        // Keep the original URL only.
    }
    let last_status = 0;
    let last_error = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
        for (const target of hosts) {
            const https_url = target.replace(/^wss:\/\//i, 'https://').replace(/^ws:\/\//i, 'http://');
            try {
                const response = await fetch(https_url, {
                    headers: { Upgrade: 'websocket', Connection: 'Upgrade', Origin: 'https://ddbot.pages.dev' },
                });
                const socket = response.webSocket;
                if (!socket) {
                    last_status = response.status;
                    continue;
                }
                try {
                    socket.__astra_workers_accepted = true;
                } catch {
                    // The caller accepts the socket when it is not extensible.
                }
                if (typeof socket.accept === 'function') socket.accept();
                return socket;
            } catch (error) {
                last_error = error;
            }
        }
        if (last_status === 429 || last_status >= 500) await sleep(600 * (attempt + 1));
        else break;
    }
    throw new DerivApiError(
        last_status ? `Deriv WebSocket upgrade failed with status ${last_status}.` : last_error?.message || 'Could not open a WebSocket to Deriv.',
        'DERIV_SOCKET_FAILED'
    );
};

const defaultSocketFactory = async url => {
    let direct_error = null;
    if (typeof globalThis.WebSocket === 'function') {
        try {
            return await directSocket(url);
        } catch (error) {
            direct_error = error;
        }
    }
    try {
        return await workerSocketUpgrade(url);
    } catch (error) {
        throw error || direct_error;
    }
};

const sendWhenOpen = (ws, send) => {
    if (typeof ws.readyState === 'number' && ws.readyState === 1) send();
    else if (ws.__astra_workers_accepted) send();
    else ws.addEventListener('open', send);
};

let request_sequence = 0;

/** Send one request over a fresh public Deriv WebSocket and resolve its reply. */
export const derivRequest = (payload, options = {}) =>
    new Promise((resolve, reject) => {
        const app_id = options.app_id || DERIV_PUBLIC_APP_ID;
        // The public options gateway needs no app id. The legacy endpoint keeps it.
        const url = DERIV_WS_URL.includes('/trading/v1/options/ws/public') ? DERIV_WS_URL : `${DERIV_WS_URL}?app_id=${encodeURIComponent(app_id)}`;
        const socket_factory = options.socket_factory || defaultSocketFactory;
        const timeout_ms = options.timeout_ms || 20000;
        request_sequence += 1;
        const req_id = request_sequence;
        let settled = false;
        let socket = null;
        let timer = null;

        const finish = (fn, value) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            try {
                if (socket && typeof socket.close === 'function') socket.close();
            } catch {
                // Ignore a socket that is already closed.
            }
            fn(value);
        };

        const on_message = event => {
            let data;
            try {
                data = typeof event.data === 'string' ? JSON.parse(event.data) : event.data;
            } catch {
                return;
            }
            if (!data || typeof data !== 'object') return;
            // Ignore replies to other requests on this single-request socket.
            if (data.req_id !== undefined && Number(data.req_id) !== req_id) return;
            if (data.error) {
                finish(reject, new DerivApiError(data.error.message || data.error.code || 'Deriv returned an error.', data.error.code || 'DERIV_API_ERROR'));
                return;
            }
            finish(resolve, data);
        };

        timer = setTimeout(() => finish(reject, new DerivApiError('Deriv did not answer in time.', 'DERIV_TIMEOUT')), timeout_ms);

        Promise.resolve()
            .then(() => socket_factory(url))
            .then(ws => {
                socket = ws;
                if (settled) {
                    try {
                        ws.close();
                    } catch {
                        // Ignore.
                    }
                    return;
                }
                const send = () => {
                    try {
                        ws.send(JSON.stringify({ ...payload, req_id }));
                    } catch (error) {
                        finish(reject, new DerivApiError(error?.message || 'Could not send the request to Deriv.', 'DERIV_SEND_FAILED'));
                    }
                };
                if (typeof ws.addEventListener === 'function') {
                    ws.addEventListener('message', on_message);
                    ws.addEventListener('error', () => finish(reject, new DerivApiError('The Deriv connection failed.', 'DERIV_SOCKET_ERROR')));
                    ws.addEventListener('close', () => {
                        if (!settled) finish(reject, new DerivApiError('Deriv closed the connection before answering.', 'DERIV_CONNECTION_CLOSED'));
                    });
                    sendWhenOpen(ws, send);
                } else if (typeof ws.on === 'function') {
                    ws.on('message', on_message);
                    ws.on('error', () => finish(reject, new DerivApiError('The Deriv connection failed.', 'DERIV_SOCKET_ERROR')));
                    if (typeof ws.readyState === 'number' && ws.readyState === 1) send();
                    else ws.on('open', send);
                } else {
                    finish(reject, new DerivApiError('Unsupported socket.', 'DERIV_SOCKET_ERROR'));
                }
            })
            .catch(error => finish(reject, error instanceof DerivApiError ? error : new DerivApiError(error?.message || 'Could not connect to Deriv.', 'DERIV_CONNECT_FAILED')));
    });

let symbols_cache = null;
const SYMBOLS_CACHE_MS = 5 * 60 * 1000;

export const fetchActiveSymbols = async (options = {}) => {
    const now = Date.now();
    if (!options.force && symbols_cache && now - symbols_cache.at < SYMBOLS_CACHE_MS) return symbols_cache.symbols;
    const response = await derivRequest({ active_symbols: 'brief' }, options);
    const symbols = Array.isArray(response.active_symbols) ? response.active_symbols : [];
    const shaped = symbols.map(item => ({
        symbol: String(item.symbol ?? item.underlying_symbol ?? ''),
        display_name: String(item.display_name ?? item.underlying_symbol_name ?? item.symbol ?? item.underlying_symbol ?? ''),
        market: String(item.market ?? ''),
        submarket: String(item.submarket ?? ''),
        market_display_name: String(item.market_display_name ?? ''),
        submarket_display_name: String(item.submarket_display_name ?? ''),
        pip: Number(item.pip ?? item.pip_size ?? 0.01) || 0.01,
        exchange_is_open: item.exchange_is_open === 1 || item.exchange_is_open === true,
        is_trading_suspended: item.is_trading_suspended === 1 || item.is_trading_suspended === true,
    })).filter(item => item.symbol);
    if (shaped.length) symbols_cache = { at: now, symbols: shaped };
    return shaped;
};

export const findSymbol = async (symbol, options = {}) => {
    const symbols = await fetchActiveSymbols(options);
    return symbols.find(item => item.symbol === symbol) || null;
};

export const fetchTicksHistory = async ({ symbol, count = 1000, end = 'latest', options = {} }) => {
    const response = await derivRequest(
        { ticks_history: symbol, adjust_start_time: 1, count: Math.min(5000, Math.max(1, Math.round(count))), end, start: 1, style: 'ticks' },
        options
    );
    const history = response.history || {};
    if (Array.isArray(response.ticks) && response.ticks.length) {
        return response.ticks
            .map(tick => ({ epoch: Number(tick.epoch), quote: Number(tick.quote), id: tick.id }))
            .filter(tick => Number.isFinite(tick.epoch) && Number.isFinite(tick.quote));
    }
    const prices = Array.isArray(history.prices) ? history.prices : [];
    const times = Array.isArray(history.times) ? history.times : [];
    const count_prices = Math.min(prices.length, times.length);
    const ticks = [];
    for (let i = 0; i < count_prices; i += 1) {
        const quote = Number(prices[i]);
        const epoch = Number(times[i]);
        if (Number.isFinite(quote) && Number.isFinite(epoch)) ticks.push({ epoch, quote });
    }
    return ticks;
};

let contracts_cache = new Map();
const CONTRACTS_CACHE_MS = 5 * 60 * 1000;

export const fetchContractsFor = async (symbol, options = {}) => {
    const now = Date.now();
    const cached = contracts_cache.get(symbol);
    if (!options.force && cached && now - cached.at < CONTRACTS_CACHE_MS) return cached.contracts;
    const response = await derivRequest({ contracts_for: symbol }, options);
    const raw = response.contracts_for;
    const list = Array.isArray(raw) ? raw : Array.isArray(raw?.available) ? raw.available : [];
    const contracts = list
        .filter(item => item && typeof item === 'object')
        .map(item => ({
            contract_type: String(item.contract_type ?? '').toUpperCase(),
            contract_category: String(item.contract_category ?? ''),
            contract_display: String(item.contract_display ?? ''),
            min_contract_duration: String(item.min_contract_duration ?? ''),
            max_contract_duration: String(item.max_contract_duration ?? ''),
            barrier_category: String(item.barrier_category ?? ''),
        }))
        .filter(item => item.contract_type);
    if (contracts.length) contracts_cache.set(symbol, { at: now, contracts });
    return contracts;
};

/** Fetch a real public payout quote (no purchase) to get the payout multiplier. */
export const fetchPayoutMultiplier = async ({ symbol, contract_type, barrier, duration = 1, currency = 'USD', options = {} }) => {
    const request = {
        proposal: 1,
        amount: 1,
        basis: 'stake',
        contract_type,
        currency,
        duration,
        duration_unit: 't',
        underlying_symbol: symbol,
    };
    if (['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contract_type)) {
        request.barrier = String(barrier);
    }
    const response = await derivRequest(request, options);
    const proposal = response.proposal;
    const ask = Number(proposal?.ask_price);
    const payout = Number(proposal?.payout);
    if (!(ask > 0) || !(payout > 0)) throw new DerivApiError('Deriv did not return a usable payout quote.', 'DERIV_NO_PAYOUT');
    return { ask_price: ask, payout, multiplier: Math.round((payout / ask) * 10000) / 10000, proposal_id: proposal?.id ?? null };
};

export const verifyDerivToken = async (token, fetchImpl = fetch) => {
    if (!token) return { ok: false, status: 401, error: 'Sign in with Deriv to use this feature.' };
    let response;
    try {
        response = await fetchImpl(DERIV_REST_ACCOUNTS, {
            headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
            signal: AbortSignal.timeout ? AbortSignal.timeout(10000) : undefined,
        });
    } catch {
        return { ok: false, status: 503, error: 'Deriv could not be reached to verify the session.' };
    }
    if (response.status === 401 || response.status === 403) {
        return { ok: false, status: 401, error: 'The Deriv session is not valid. Sign in again.' };
    }
    if (!response.ok) return { ok: false, status: 502, error: `Deriv could not verify the session (HTTP ${response.status}).` };
    let body = {};
    try {
        body = await response.json();
    } catch {
        return { ok: false, status: 502, error: 'Deriv returned an unexpected response.' };
    }
    const accounts = Array.isArray(body?.data) ? body.data : [];
    if (!accounts.length) return { ok: false, status: 401, error: 'No Deriv account is linked to this session.' };
    return { ok: true, accounts };
};

export const isDemoDerivAccount = account =>
    account?.account_type === 'demo' || account?.account_type === 'virtual' || /^VR/i.test(String(account?.account_id ?? ''));

export const pickDerivAccount = (accounts, wanted_id) => {
    const list = Array.isArray(accounts) ? accounts : [];
    const wanted = String(wanted_id ?? '').trim();
    if (wanted) {
        const found = list.find(account => String(account.account_id) === wanted);
        if (found) return found;
    }
    return list.find(isDemoDerivAccount) || list[0] || null;
};
