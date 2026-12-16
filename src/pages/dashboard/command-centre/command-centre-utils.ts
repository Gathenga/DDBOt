/**
 * Dashboard data helpers for DAVIES TRADING HUB.
 *
 * Everything here works on real values that the app already has.
 * There are no sample trades and no made-up balances.
 */

export type TRange = 'today' | '7d' | '30d' | 'all';

export type TSessionTrade = {
    profit: number;
    date?: unknown;
    is_open?: boolean;
};

export type TSessionStats = {
    total: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    net: number;
    gross_profit: number;
    gross_loss: number;
    largest_win: number;
    largest_loss: number;
    max_drawdown: number;
};

export const EMPTY_STATS: TSessionStats = {
    total: 0,
    wins: 0,
    losses: 0,
    win_rate: null,
    net: 0,
    gross_profit: 0,
    gross_loss: 0,
    largest_win: 0,
    largest_loss: 0,
    max_drawdown: 0,
};

export const parseTradeDate = (value: unknown): Date | null => {
    if (!value) return null;

    if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value;

    if (typeof value === 'number') {
        // Deriv epochs are in seconds.
        const date = new Date(value < 1e12 ? value * 1000 : value);
        return Number.isNaN(date.getTime()) ? null : date;
    }

    if (typeof value === 'string') {
        const normalised = value.replace(/\s+GMT$/, ' GMT').trim();
        const date = new Date(normalised);
        if (!Number.isNaN(date.getTime())) return date;

        // "2026-12-12 10:20:00" has no zone. Treat it as UTC.
        const iso_like = normalised.replace(' ', 'T') + 'Z';
        const fallback = new Date(iso_like);
        return Number.isNaN(fallback.getTime()) ? null : fallback;
    }

    return null;
};

export const toLocalDayKey = (date: Date) => {
    const year = date.getFullYear();
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${year}-${month}-${day}`;
};

export const getRangeStart = (range: TRange, now: Date = new Date()): Date | null => {
    if (range === 'all') return null;

    const start = new Date(now.getTime());
    if (range === 'today') {
        start.setHours(0, 0, 0, 0);
        return start;
    }

    const days = range === '7d' ? 7 : 30;
    start.setDate(start.getDate() - (days - 1));
    start.setHours(0, 0, 0, 0);
    return start;
};

export const filterTradesByRange = <T extends TSessionTrade>(
    trades: T[],
    range: TRange,
    now: Date = new Date()
): T[] => {
    const start = getRangeStart(range, now);
    if (!start) return trades;

    return trades.filter(trade => {
        const date = parseTradeDate(trade.date);
        return date ? date >= start : false;
    });
};

/** Statistics from completed trades only. Open trades are ignored. */
export const calculateSessionStats = (trades: TSessionTrade[]): TSessionStats => {
    const closed = trades.filter(trade => !trade.is_open && Number.isFinite(trade.profit));
    if (closed.length === 0) return { ...EMPTY_STATS };

    let wins = 0;
    let losses = 0;
    let gross_profit = 0;
    let gross_loss = 0;
    let largest_win = 0;
    let largest_loss = 0;
    let cumulative = 0;
    let peak = 0;
    let max_drawdown = 0;

    closed.forEach(trade => {
        const profit = trade.profit;
        if (profit > 0) {
            wins += 1;
            gross_profit += profit;
            largest_win = Math.max(largest_win, profit);
        } else if (profit < 0) {
            losses += 1;
            gross_loss += profit;
            largest_loss = Math.min(largest_loss, profit);
        }

        cumulative += profit;
        peak = Math.max(peak, cumulative);
        max_drawdown = Math.max(max_drawdown, peak - cumulative);
    });

    return {
        total: closed.length,
        wins,
        losses,
        win_rate: closed.length ? (wins / closed.length) * 100 : null,
        net: cumulative,
        gross_profit,
        gross_loss,
        largest_win,
        largest_loss,
        max_drawdown,
    };
};

export type TDailyPoint = {
    key: string;
    label: string;
    profit: number;
    count: number;
};

/** Profit and trade count for each local day in the selected range. */
export const buildDailyPerformance = (
    trades: TSessionTrade[],
    range: TRange,
    now: Date = new Date()
): TDailyPoint[] => {
    const in_range = filterTradesByRange(trades, range, now);
    const buckets = new Map<string, TDailyPoint>();

    const days = range === 'today' ? 1 : range === '7d' ? 7 : range === '30d' ? 30 : 0;

    if (days > 0) {
        for (let index = days - 1; index >= 0; index -= 1) {
            const date = new Date(now.getTime());
            date.setDate(date.getDate() - index);
            const key = toLocalDayKey(date);
            buckets.set(key, {
                key,
                label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                profit: 0,
                count: 0,
            });
        }
    }

    in_range.forEach(trade => {
        const date = parseTradeDate(trade.date);
        if (!date) return;
        const key = toLocalDayKey(date);
        if (!buckets.has(key)) {
            buckets.set(key, {
                key,
                label: date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
                profit: 0,
                count: 0,
            });
        }
        const bucket = buckets.get(key) as TDailyPoint;
        bucket.profit += trade.profit;
        bucket.count += 1;
    });

    return [...buckets.values()].sort((a, b) => a.key.localeCompare(b.key));
};

/** Running total of profit, used for the profit/loss line chart. */
export const buildCumulativeProfit = (trades: TSessionTrade[]): number[] => {
    let total = 0;
    return trades
        .filter(trade => !trade.is_open && Number.isFinite(trade.profit))
        .map(trade => {
            total += trade.profit;
            return total;
        });
};

export type TBalanceSample = {
    time: number;
    value: number;
};

export const BALANCE_HISTORY_PREFIX = 'davies-balance-history:';
export const MAX_BALANCE_SAMPLES = 500;

const getStorage = () => (typeof window === 'undefined' ? null : window.localStorage);

/** Read the samples saved on this device for one account. */
export const loadBalanceHistory = (loginid: string): TBalanceSample[] => {
    const storage = getStorage();
    if (!storage || !loginid) return [];

    try {
        const raw = storage.getItem(`${BALANCE_HISTORY_PREFIX}${loginid}`);
        if (!raw) return [];
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        return parsed.filter(
            (item): item is TBalanceSample =>
                !!item && typeof item.time === 'number' && typeof item.value === 'number' && Number.isFinite(item.value)
        );
    } catch {
        return [];
    }
};

export const saveBalanceHistory = (loginid: string, samples: TBalanceSample[]) => {
    const storage = getStorage();
    if (!storage || !loginid) return;

    try {
        storage.setItem(`${BALANCE_HISTORY_PREFIX}${loginid}`, JSON.stringify(samples.slice(-MAX_BALANCE_SAMPLES)));
    } catch {
        // Storage can be full or blocked. The dashboard still works.
    }
};

/**
 * Add a balance sample. Samples closer than `min_gap_ms` are ignored, so a
 * fast balance stream cannot grow the history without limit.
 */
export const appendBalanceSample = (
    samples: TBalanceSample[],
    value: number,
    time: number = Date.now(),
    min_gap_ms = 60_000
): TBalanceSample[] => {
    if (!Number.isFinite(value)) return samples;

    const last = samples[samples.length - 1];
    if (last && time - last.time < min_gap_ms) return samples;

    return [...samples, { time, value }].slice(-MAX_BALANCE_SAMPLES);
};

export const filterBalanceSamples = (
    samples: TBalanceSample[],
    range: TRange,
    now: Date = new Date()
): TBalanceSample[] => {
    const start = getRangeStart(range, now);
    if (!start) return samples;
    return samples.filter(sample => sample.time >= start.getTime());
};

export type TRates = {
    per_usd: Record<string, number>;
    updated_at: number | null;
    status: 'idle' | 'loading' | 'ready' | 'unavailable';
    source?: string;
    cached?: boolean;
};

export const EMPTY_RATES: TRates = { per_usd: {}, updated_at: null, status: 'idle' };

/** Convert an amount. Returns null when there is no real rate. */
export const convertAmount = (amount: number, from: string, to: string, rates: TRates): number | null => {
    if (!Number.isFinite(amount)) return null;

    const from_code = from?.toUpperCase();
    const to_code = to?.toUpperCase();
    if (!from_code || !to_code) return null;
    if (from_code === to_code) return amount;

    const from_rate = from_code === 'USD' ? 1 : rates.per_usd[from_code];
    const to_rate = to_code === 'USD' ? 1 : rates.per_usd[to_code];
    if (!from_rate || !to_rate) return null;

    return (amount / from_rate) * to_rate;
};

export const formatAmount = (amount: number | null, currency: string, maximum_fraction_digits = 2) => {
    if (amount === null || !Number.isFinite(amount)) return '—';

    try {
        return new Intl.NumberFormat(undefined, {
            style: 'currency',
            currency,
            maximumFractionDigits: maximum_fraction_digits,
            minimumFractionDigits: 0,
        }).format(amount);
    } catch {
        return `${amount.toFixed(maximum_fraction_digits)} ${currency}`;
    }
};

export const formatSignedAmount = (amount: number | null, currency: string) => {
    if (amount === null || !Number.isFinite(amount)) return '—';
    const formatted = formatAmount(Math.abs(amount), currency);
    if (amount > 0) return `+${formatted}`;
    if (amount < 0) return `-${formatted}`;
    return formatted;
};

/** Human text for how old the last market tick is. */
export const describeTickAge = (epoch_seconds: number | null, now: number = Date.now()) => {
    if (!epoch_seconds) return 'No tick received';

    const age_seconds = Math.max(0, Math.round(now / 1000 - epoch_seconds));
    if (age_seconds < 5) return 'Live now';
    if (age_seconds < 60) return `${age_seconds}s ago`;

    const minutes = Math.round(age_seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;

    const hours = Math.round(minutes / 60);
    return `${hours}h ago`;
};

/** Fair label for data freshness. Not a prediction. */
export const describeFreshness = (epoch_seconds: number | null, now: number = Date.now()) => {
    if (!epoch_seconds) return 'No data';

    const age_seconds = Math.max(0, Math.round(now / 1000 - epoch_seconds));
    if (age_seconds <= 10) return 'Fresh';
    if (age_seconds <= 60) return 'A few seconds old';
    if (age_seconds <= 300) return 'Delayed';
    return 'Stale';
};
