/**
 * NEXUS browser market-data collector.
 *
 * Deriv rate-limits the shared Cloudflare egress on its public WebSocket
 * gateway (HTTP 429), so the NEXUS server cannot always read ticks, contract
 * lists and payout quotes itself. The browser already holds the signed-in
 * Deriv WebSocket, so this module reads the same real Deriv data there and
 * sends it with the NEXUS request. The NEXUS server still does all of the
 * statistics, ranking, backtesting and verdicts. Nothing here is simulated:
 * every value comes from Deriv, and a failed read is simply left out.
 */
import { api_base } from '@/external/bot-skeleton';
import { requestProposal } from '@/pages/trading-tools/trading-api';
import type { TInstrument } from '@/pages/trading-tools/trading-tools-utils';

export type TNexusMarketDataPack = {
    symbols: Array<{
        symbol: string;
        display_name: string;
        market: string;
        submarket: string;
        pip: number;
        exchange_is_open: boolean;
        is_trading_suspended: boolean;
    }>;
    ticks: Record<string, Array<[number, number]>>;
    contracts: Record<string, Array<{ contract_type: string; contract_category: string; contract_display: string }>>;
    payouts: Record<string, { multiplier: number; ask_price: number; payout: number }>;
};

export type TNexusPendingPayout = { key: string; symbol: string; contract_type: string; barrier: number | null };

export type TNexusBacktestHint = { market: string; contract_type: string; barrier: number | string | null };

const DEFAULT_SYMBOLS = ['R_100', 'R_75', 'R_50', 'R_25', 'R_10', '1HZ100V', '1HZ75V', '1HZ50V', '1HZ25V', '1HZ10V'];
const WIDE_SYMBOLS = ['R_100', 'R_75', 'R_50', 'R_25', 'R_10', '1HZ100V', '1HZ75V', 'JD100', 'JD75', 'JD50'];
const TOTAL_TICK_BUDGET = 12000;
const MAX_TICKS_PER_MARKET = 5000;
const DATA_TIMEOUT_MS = 12000;

const emptyPack = (): TNexusMarketDataPack => ({ symbols: [], ticks: {}, contracts: {}, payouts: {} });

const withTimeout = <T>(promise: Promise<T>, ms: number, message: string): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, timeout]).finally(() => {
        if (timer) clearTimeout(timer);
    });
};

const sendDeriv = async (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const api = api_base.api;
    if (!api) throw new Error('Deriv is not connected. Real market data is not available.');
    const response = await withTimeout(Promise.resolve(api.send(payload)), DATA_TIMEOUT_MS, 'Deriv did not answer the market data request in time.');
    const record = (response || {}) as Record<string, unknown>;
    if (record.error) {
        const nested = record.error as { message?: string };
        throw new Error(nested?.message || 'Deriv rejected the market data request.');
    }
    return record;
};

const accountCurrency = (): string => {
    try {
        const info = (api_base as unknown as { account_info?: { currency?: string } }).account_info;
        if (info?.currency) return String(info.currency).toUpperCase();
        const details = JSON.parse(localStorage.getItem('client_account_details') || 'null');
        const loginid = localStorage.getItem('active_loginid');
        if (details && loginid) {
            const active = JSON.parse(localStorage.getItem('clientAccounts') || '{}')?.[loginid];
            if (active?.currency) return String(active.currency).toUpperCase();
        }
    } catch {
        // Fall through to the default currency.
    }
    return 'USD';
};

/** Map the browser's active-symbol list into the bounded pack shape. */
const ensureSymbols = async (pack: TNexusMarketDataPack): Promise<void> => {
    if (pack.symbols.length) return;
    type TRawSymbol = { symbol?: string; underlying_symbol?: string; display_name?: string; underlying_symbol_name?: string; market?: string; submarket?: string; pip?: number | string; exchange_is_open?: number | boolean; is_trading_suspended?: number | boolean };
    let list = (api_base.active_symbols || []) as TRawSymbol[];
    if (!list.length) {
        const response = await sendDeriv({ active_symbols: 'brief' });
        list = Array.isArray(response.active_symbols) ? (response.active_symbols as TRawSymbol[]) : [];
    }
    const pip_sizes = (api_base as unknown as { pip_sizes?: Record<string, number> }).pip_sizes || {};
    // The app stores either the pip size (0.01) or the decimal count (2) for a
    // symbol, depending on the connection type. The server needs the pip size.
    const normalisePip = (raw: unknown): number => {
        const value = Number(raw);
        if (Number.isFinite(value) && value > 0 && value < 1) return value;
        if (Number.isFinite(value) && value >= 1 && value <= 8) return Number((10 ** -Math.round(value)).toFixed(8));
        return 0.01;
    };
    pack.symbols = list
        .map(item => {
            const symbol = String(item.symbol ?? item.underlying_symbol ?? '').toUpperCase();
            return {
                symbol,
                display_name: String(item.display_name ?? item.underlying_symbol_name ?? symbol),
                market: String(item.market ?? 'synthetic_index'),
                submarket: String(item.submarket ?? ''),
                pip: normalisePip(Number(pip_sizes[symbol]) > 0 ? pip_sizes[symbol] : item.pip),
                exchange_is_open: item.exchange_is_open === undefined ? true : item.exchange_is_open === 1 || item.exchange_is_open === true,
                is_trading_suspended: item.is_trading_suspended === 1 || item.is_trading_suspended === true,
            };
        })
        .filter(item => item.symbol);
};

const ensureTicks = async (pack: TNexusMarketDataPack, symbol: string, count: number): Promise<void> => {
    if ((pack.ticks[symbol]?.length || 0) >= count) return;
    const response = await sendDeriv({ ticks_history: symbol, count, end: 'latest', style: 'ticks' });
    const ticks: Array<[number, number]> = [];
    if (Array.isArray(response.ticks)) {
        for (const item of response.ticks as Array<{ epoch?: number; quote?: number }>) {
            const epoch = Number(item?.epoch);
            const quote = Number(item?.quote);
            if (Number.isFinite(epoch) && Number.isFinite(quote) && quote > 0) ticks.push([epoch, quote]);
        }
    } else {
        const history = (response.history || {}) as { prices?: unknown[]; times?: unknown[] };
        const prices = Array.isArray(history.prices) ? history.prices : [];
        const times = Array.isArray(history.times) ? history.times : [];
        const size = Math.min(prices.length, times.length);
        for (let index = 0; index < size; index += 1) {
            const quote = Number(prices[index]);
            const epoch = Number(times[index]);
            if (Number.isFinite(epoch) && Number.isFinite(quote) && quote > 0) ticks.push([epoch, quote]);
        }
    }
    if (ticks.length) pack.ticks[symbol] = ticks;
};

const ensureContracts = async (pack: TNexusMarketDataPack, symbol: string): Promise<void> => {
    if (pack.contracts[symbol]?.length) return;
    const response = await sendDeriv({ contracts_for: symbol });
    const raw = response.contracts_for as unknown;
    const list = (Array.isArray(raw) ? raw : Array.isArray((raw as { available?: unknown[] })?.available) ? (raw as { available: unknown[] }).available : []) as Array<Record<string, unknown>>;
    const contracts = list
        .map(item => ({
            contract_type: String(item?.contract_type ?? '').toUpperCase(),
            contract_category: String(item?.contract_category ?? ''),
            contract_display: String(item?.contract_display ?? ''),
        }))
        .filter(item => item.contract_type);
    if (contracts.length) pack.contracts[symbol] = contracts;
};

const round4 = (value: number) => Math.round(value * 10000) / 10000;

/** Ask Deriv for real payout quotes for the exact contracts the server needs. */
const fillPayouts = async (pack: TNexusMarketDataPack, pending: TNexusPendingPayout[], currency: string): Promise<boolean> => {
    let filled = 0;
    for (const item of pending) {
        if (pack.payouts[item.key]) {
            filled += 1;
            continue;
        }
        try {
            const instrument: TInstrument = {
                symbol: item.symbol,
                contract_type: item.contract_type,
                stake: '1',
                duration: '1',
                duration_unit: 't',
                prediction: item.barrier === null || item.barrier === undefined ? '' : String(item.barrier),
            };
            const result = await requestProposal(instrument, currency);
            if (!result.ok) continue;
            const ask = Number(result.proposal.ask_price);
            const payout = Number(result.proposal.payout);
            if (!(ask > 0) || !(payout > 0)) continue;
            pack.payouts[item.key] = { multiplier: round4(payout / ask), ask_price: ask, payout };
            filled += 1;
        } catch {
            // Leave this quote out; the server reports it honestly.
        }
    }
    return filled > 0;
};

const symbolsFromText = (text: string): string[] => {
    const found = new Set<string>();
    const clean = String(text || '').toUpperCase();
    for (const match of clean.matchAll(/\b(R_\d{2,3}|1HZ\d{1,3}V|JD\d{2,3})\b/g)) found.add(match[1]);
    for (const match of clean.matchAll(/VOLATILITY\s*(\d+)\s*\(?1S\)?/g)) found.add(`1HZ${match[1]}V`);
    for (const match of clean.matchAll(/VOLATILITY\s*(\d+)/g)) found.add(`R_${match[1]}`);
    for (const match of clean.matchAll(/JUMP\s*(\d+)/g)) found.add(`JD${match[1]}`);
    return [...found].filter(symbol => /^(R_\d{2,3}|1HZ\d{1,3}V|JD\d{2,3})$/.test(symbol));
};

const tickCountFromText = (text: string): number | null => {
    const match = /([\d,]{3,7})\s*TICKS/i.exec(String(text || ''));
    if (!match) return null;
    const value = Number(match[1].replace(/,/g, ''));
    return Number.isFinite(value) && value > 0 ? Math.min(MAX_TICKS_PER_MARKET, Math.max(200, Math.round(value))) : null;
};

type TPlan = { symbols: string[]; ticks_per_symbol: number; need_contracts: boolean; prefill_payouts: Array<{ symbol: string; contract_type: string; barrier: number | null }>; currency: string };

const contractFromBody = (body: Record<string, unknown>): Array<{ symbol: string; contract_type: string; barrier: number | null }> => {
    const contract_type = String(body.contract_type || '').toUpperCase();
    if (!contract_type) return [];
    const symbols = Array.isArray(body.symbols) && body.symbols.length ? body.symbols.map(item => String(item).toUpperCase()) : body.market ? [String(body.market).toUpperCase()] : [];
    const barrier = body.barrier === null || body.barrier === undefined || body.barrier === '' ? null : Number(body.barrier);
    const needs_barrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(contract_type);
    // A bare family request ("strongest Over") screens barriers on the server,
    // so its payout is requested after the server picks the barrier.
    if (needs_barrier && (barrier === null || !Number.isFinite(barrier))) return [];
    return symbols.map(symbol => ({ symbol, contract_type, barrier: needs_barrier ? barrier : null }));
};

const planForRequest = (path: string, body: Record<string, unknown>): TPlan => {
    const currency = accountCurrency();
    const clampCount = (requested: number, symbols: number) => {
        const per = Math.min(MAX_TICKS_PER_MARKET, Math.max(200, Math.floor(TOTAL_TICK_BUDGET / Math.max(1, symbols))));
        return Math.max(200, Math.min(requested, per));
    };
    if (path === 'chat') {
        const message = String(body.message || '');
        const named = symbolsFromText(message);
        const symbols = named.length ? named : DEFAULT_SYMBOLS;
        const requested = tickCountFromText(message) || (named.length ? 2000 : 1000);
        return { symbols, ticks_per_symbol: clampCount(requested, symbols.length), need_contracts: true, prefill_payouts: [], currency };
    }
    if (path === 'markets/analyse' || path === 'autonomous/plan') {
        const requested_symbols = Array.isArray(body.symbols) && body.symbols.length ? body.symbols.map(item => String(item).toUpperCase()) : null;
        const symbols = requested_symbols || (body.contract_type ? WIDE_SYMBOLS : DEFAULT_SYMBOLS);
        const requested = path === 'autonomous/plan' ? Math.max(1500, Number(body.backtest_tick_count) || 2000, Number(body.tick_count) || 0) : Number(body.tick_count) || 1000;
        return { symbols, ticks_per_symbol: clampCount(requested, symbols.length), need_contracts: true, prefill_payouts: contractFromBody({ ...body, symbols }), currency };
    }
    if (path === 'strategies/generate') {
        const market = String(body.market || body.symbol || '').toUpperCase();
        if (!market) return { symbols: [], ticks_per_symbol: 0, need_contracts: false, prefill_payouts: [], currency };
        return { symbols: [market], ticks_per_symbol: 0, need_contracts: true, prefill_payouts: [], currency };
    }
    if (path === 'backtests') {
        const hint = body.strategy_hint as TNexusBacktestHint | undefined;
        if (!hint?.market) return { symbols: [], ticks_per_symbol: 0, need_contracts: false, prefill_payouts: [], currency };
        const symbol = String(hint.market).toUpperCase();
        const requested = Math.max(200, Math.min(MAX_TICKS_PER_MARKET, Number(body.tick_count) || 2000));
        const barrier = hint.barrier === null || hint.barrier === undefined || hint.barrier === '' ? null : Number(hint.barrier);
        const needs_barrier = ['DIGITOVER', 'DIGITUNDER', 'DIGITMATCH', 'DIGITDIFF'].includes(String(hint.contract_type || '').toUpperCase());
        return {
            symbols: [symbol],
            ticks_per_symbol: requested,
            need_contracts: true,
            prefill_payouts: [{ symbol, contract_type: String(hint.contract_type || '').toUpperCase(), barrier: needs_barrier && Number.isFinite(barrier as number) ? (barrier as number) : null }],
            currency,
        };
    }
    return { symbols: [], ticks_per_symbol: 0, need_contracts: false, prefill_payouts: [], currency };
};

const collectPack = async (pack: TNexusMarketDataPack, plan: TPlan): Promise<void> => {
    await ensureSymbols(pack);
    const work: Array<() => Promise<void>> = [];
    for (const symbol of plan.symbols) {
        if (plan.ticks_per_symbol > 0) work.push(() => ensureTicks(pack, symbol, plan.ticks_per_symbol));
        if (plan.need_contracts) work.push(() => ensureContracts(pack, symbol));
    }
    // Small batches: the shared Deriv WebSocket handles a few requests at once.
    for (let index = 0; index < work.length; index += 3) {
        await Promise.all(work.slice(index, index + 3).map(task => task().catch(() => undefined)));
    }
    for (const item of plan.prefill_payouts) {
        if (!item.contract_type) continue;
        const key = `${item.symbol}|${item.contract_type}|${item.barrier === null ? '' : item.barrier}`;
        if (!pack.payouts[key]) await fillPayouts(pack, [{ key, ...item }], plan.currency);
    }
};

/**
 * Send a NEXUS request with real browser-read Deriv data attached, and repeat
 * once when the server asks for payout quotes for the contracts it selected.
 */
/** Make sure the shared Deriv WebSocket is open before reading from it. */
const ensureConnection = async (): Promise<boolean> => {
    for (let attempt = 0; attempt < 24; attempt += 1) {
        if (api_base.api) return true;
        if (attempt === 0) {
            try {
                await api_base.init?.();
            } catch {
                // Keep waiting for the shared connection.
            }
        }
        await new Promise(resolve => setTimeout(resolve, 250));
    }
    return Boolean(api_base.api);
};

export const withNexusMarketData = async <T extends Record<string, unknown>>(
    path: string,
    body: Record<string, unknown>,
    send: (body_with_market_data: Record<string, unknown>) => Promise<T>
): Promise<T> => {
    const plan = planForRequest(path, body);
    if (!plan.symbols.length) return send(body);
    if (!(await ensureConnection())) return send(body);
    const pack = emptyPack();
    try {
        await collectPack(pack, plan);
    } catch {
        // Without browser data the server falls back to its own Deriv client.
        return send(body);
    }
    if (!Object.keys(pack.ticks).length) return send(body);

    let result = await send({ ...body, market_data: pack });
    for (let pass = 0; pass < 2; pass += 1) {
        const pending = (result as { payout_pending?: TNexusPendingPayout[] } | null)?.payout_pending;
        if (!Array.isArray(pending) || !pending.length) break;
        const filled = await fillPayouts(pack, pending, plan.currency);
        if (!filled) break;
        result = await send({ ...body, market_data: pack });
    }
    const still_pending = (result as { pending_payouts?: boolean } | null)?.pending_payouts === true;
    if (result && typeof result === 'object') {
        delete (result as Record<string, unknown>).payout_pending;
        delete (result as Record<string, unknown>).pending_payouts;
    }
    if (still_pending && path === 'chat') {
        throw new Error('NEXUS could not read the real Deriv payout quote for this instruction, so it returned no result. Nothing was saved or traded. Try again.');
    }
    return result;
};
