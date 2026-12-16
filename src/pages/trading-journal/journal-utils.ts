/**
 * Pure helpers for the Phase 8 trading journal.
 * No React, no network and no storage live here, so the rules are easy to test.
 */

export const JOURNAL_VERSION = 1;
export const MAX_JOURNAL_TRADES = 2000;
export const MAX_JOURNAL_SESSIONS = 500;

export type TTradeSource = 'manual-trader' | 'bulk-trader' | 'bot-builder' | 'signal-trader' | 'manual-entry';
export type TTradeOutcome = 'won' | 'lost' | 'open' | 'sold' | 'unknown';
export type TBalanceSource = 'deriv' | 'manual' | 'unavailable';
export type TSessionStatus = 'active' | 'completed';

export type TJournalTrade = {
    id: string;
    account: string;
    currency: string;
    contract_id: number | null;
    symbol: string;
    contract_type: string;
    buy_price: number | null;
    payout: number | null;
    profit: number | null;
    entry_at: number;
    exit_at: number | null;
    outcome: TTradeOutcome;
    source: TTradeSource;
    verified: boolean;
    notes: string;
    tags: string[];
    session_id: string | null;
    updated_at: number;
};

export type TJournalSession = {
    id: string;
    account: string;
    currency: string;
    status: TSessionStatus;
    started_at: number;
    ended_at: number | null;
    starting_balance: number | null;
    starting_balance_source: TBalanceSource;
    ending_balance: number | null;
    ending_balance_source: TBalanceSource;
};

export type TJournalData = {
    version: number;
    sessions: TJournalSession[];
    trades: TJournalTrade[];
};

export const SOURCE_LABELS: Record<TTradeSource, string> = {
    'manual-trader': 'Manual Trader',
    'bulk-trader': 'Bulk Trader',
    'bot-builder': 'Bot Builder',
    'signal-trader': 'Signal Trader',
    'manual-entry': 'Manual Entry',
};

export const OUTCOME_LABELS: Record<TTradeOutcome, string> = {
    won: 'Won',
    lost: 'Lost',
    open: 'Open',
    sold: 'Sold',
    unknown: 'Unknown',
};

export const BALANCE_SOURCE_LABELS: Record<TBalanceSource, string> = {
    deriv: 'From Deriv',
    manual: 'Entered by you',
    unavailable: 'Unavailable',
};

const TRADE_SOURCES: TTradeSource[] = ['manual-trader', 'bulk-trader', 'bot-builder', 'signal-trader', 'manual-entry'];
const TRADE_OUTCOMES: TTradeOutcome[] = ['won', 'lost', 'open', 'sold', 'unknown'];
const BALANCE_SOURCES: TBalanceSource[] = ['deriv', 'manual', 'unavailable'];

export const emptyJournal = (): TJournalData => ({ version: JOURNAL_VERSION, sessions: [], trades: [] });

const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const numberOrNull = (value: unknown): number | null => {
    if (value === null || value === undefined || value === '') return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
};
const stringOr = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback);

const normaliseTrade = (raw: unknown): TJournalTrade | null => {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id) return null;
    if (typeof record.account !== 'string' || !record.account) return null;
    const entry_at = numberOrNull(record.entry_at);
    if (entry_at === null) return null;
    const source = TRADE_SOURCES.includes(record.source as TTradeSource)
        ? (record.source as TTradeSource)
        : 'manual-entry';
    const outcome = TRADE_OUTCOMES.includes(record.outcome as TTradeOutcome)
        ? (record.outcome as TTradeOutcome)
        : 'unknown';
    const tags = Array.isArray(record.tags)
        ? record.tags.filter((tag): tag is string => typeof tag === 'string').slice(0, 12)
        : [];

    return {
        id: record.id,
        account: record.account,
        currency: stringOr(record.currency, 'USD') || 'USD',
        contract_id: numberOrNull(record.contract_id),
        symbol: stringOr(record.symbol),
        contract_type: stringOr(record.contract_type),
        buy_price: numberOrNull(record.buy_price),
        payout: numberOrNull(record.payout),
        profit: numberOrNull(record.profit),
        entry_at,
        exit_at: numberOrNull(record.exit_at),
        outcome,
        source,
        verified: record.verified === true,
        notes: stringOr(record.notes).slice(0, 1000),
        tags,
        session_id: typeof record.session_id === 'string' ? record.session_id : null,
        updated_at: numberOrNull(record.updated_at) ?? entry_at,
    };
};

const normaliseSession = (raw: unknown): TJournalSession | null => {
    if (!raw || typeof raw !== 'object') return null;
    const record = raw as Record<string, unknown>;
    if (typeof record.id !== 'string' || !record.id) return null;
    if (typeof record.account !== 'string' || !record.account) return null;
    const started_at = numberOrNull(record.started_at);
    if (started_at === null) return null;

    const status: TSessionStatus = record.status === 'completed' ? 'completed' : 'active';
    const starting_balance_source = BALANCE_SOURCES.includes(record.starting_balance_source as TBalanceSource)
        ? (record.starting_balance_source as TBalanceSource)
        : 'unavailable';
    const ending_balance_source = BALANCE_SOURCES.includes(record.ending_balance_source as TBalanceSource)
        ? (record.ending_balance_source as TBalanceSource)
        : 'unavailable';

    return {
        id: record.id,
        account: record.account,
        currency: stringOr(record.currency, 'USD') || 'USD',
        status,
        started_at,
        ended_at: numberOrNull(record.ended_at),
        starting_balance: numberOrNull(record.starting_balance),
        starting_balance_source,
        ending_balance: numberOrNull(record.ending_balance),
        ending_balance_source,
    };
};

/**
 * Reads stored text and returns safe data. Unknown, old or broken records are
 * dropped, not trusted. Records that belong to another account are removed so
 * one account can never read another account's journal.
 */
export const parseJournal = (raw: string | null | undefined, account: string): TJournalData => {
    if (!raw) return emptyJournal();
    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return emptyJournal();
    }
    if (!parsed || typeof parsed !== 'object') return emptyJournal();
    const record = parsed as Record<string, unknown>;
    const sessions = Array.isArray(record.sessions) ? record.sessions : [];
    const trades = Array.isArray(record.trades) ? record.trades : [];

    return {
        version: JOURNAL_VERSION,
        sessions: sessions
            .map(normaliseSession)
            .filter((session): session is TJournalSession => !!session && session.account === account)
            .sort((a, b) => b.started_at - a.started_at)
            .slice(0, MAX_JOURNAL_SESSIONS),
        trades: trades
            .map(normaliseTrade)
            .filter((trade): trade is TJournalTrade => !!trade && trade.account === account)
            .sort((a, b) => b.entry_at - a.entry_at)
            .slice(0, MAX_JOURNAL_TRADES),
    };
};

export const serialiseJournal = (data: TJournalData): string =>
    JSON.stringify({ version: JOURNAL_VERSION, sessions: data.sessions, trades: data.trades });

export const isCompletedOutcome = (outcome: TTradeOutcome): boolean =>
    outcome === 'won' || outcome === 'lost' || outcome === 'sold';

export const isVerifiedTrade = (trade: TJournalTrade): boolean => trade.verified;

export const canEditTradeDetails = (trade: TJournalTrade): boolean => !trade.verified;

export const canDeleteTrade = (trade: TJournalTrade): boolean => !trade.verified;

export type TTradeMetrics = {
    total: number;
    completed: number;
    decided: number;
    wins: number;
    losses: number;
    sold: number;
    open: number;
    win_rate: number | null;
    realised_pl: number;
    average_win: number | null;
    average_loss: number | null;
    largest_win: number | null;
    largest_loss: number | null;
    other_currency_count: number;
};

export const calculateTradeMetrics = (trades: TJournalTrade[], currency?: string): TTradeMetrics => {
    const usable = currency ? trades.filter(trade => trade.currency === currency) : trades;
    const other_currency_count = trades.length - usable.length;

    let wins = 0;
    let losses = 0;
    let sold = 0;
    let open = 0;
    let completed = 0;
    let realised_pl = 0;
    let win_sum = 0;
    let loss_sum = 0;
    let largest_win: number | null = null;
    let largest_loss: number | null = null;

    usable.forEach(trade => {
        if (trade.outcome === 'open') open += 1;
        if (trade.outcome === 'won') wins += 1;
        if (trade.outcome === 'lost') losses += 1;
        if (trade.outcome === 'sold') sold += 1;

        if (isCompletedOutcome(trade.outcome)) {
            completed += 1;
            if (isNumber(trade.profit)) {
                realised_pl += trade.profit;
                if (trade.profit > 0) {
                    win_sum += trade.profit;
                    largest_win = largest_win === null ? trade.profit : Math.max(largest_win, trade.profit);
                } else if (trade.profit < 0) {
                    loss_sum += trade.profit;
                    largest_loss = largest_loss === null ? trade.profit : Math.min(largest_loss, trade.profit);
                }
            }
        }
    });

    const decided = wins + losses;

    return {
        total: usable.length,
        completed,
        decided,
        wins,
        losses,
        sold,
        open,
        win_rate: decided > 0 ? Math.round((wins / decided) * 10000) / 100 : null,
        realised_pl: roundMoney(realised_pl),
        average_win: wins > 0 ? roundMoney(win_sum / wins) : null,
        average_loss: losses > 0 ? roundMoney(loss_sum / losses) : null,
        largest_win: largest_win === null ? null : roundMoney(largest_win),
        largest_loss: largest_loss === null ? null : roundMoney(largest_loss),
        other_currency_count,
    };
};

export const roundMoney = (value: number): number => Math.round((value + Number.EPSILON) * 100) / 100;

export const growthPercentage = (starting_balance: number | null, ending_balance: number | null): number | null => {
    if (!isNumber(starting_balance) || starting_balance <= 0) return null;
    if (!isNumber(ending_balance)) return null;
    return Math.round(((ending_balance - starting_balance) / starting_balance) * 10000) / 100;
};

export const sessionDuration = (session: Pick<TJournalSession, 'started_at' | 'ended_at'>, now = Date.now()): number =>
    Math.max(0, (session.ended_at ?? now) - session.started_at);

export type TSessionSummary = {
    session: TJournalSession;
    realised_pl: number;
    completed: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    growth: number | null;
    duration_ms: number;
    latest_balance: number | null;
    open_trades: number;
};

export const summariseSession = (
    session: TJournalSession,
    trades: TJournalTrade[],
    options: { latest_balance?: number | null; now?: number } = {}
): TSessionSummary => {
    const session_trades = trades.filter(trade => trade.session_id === session.id && trade.account === session.account);
    const metrics = calculateTradeMetrics(session_trades, session.currency);
    const latest_balance =
        session.status === 'active' && isNumber(options.latest_balance ?? null)
            ? (options.latest_balance as number)
            : session.ending_balance;

    return {
        session,
        realised_pl: metrics.realised_pl,
        completed: metrics.completed,
        wins: metrics.wins,
        losses: metrics.losses,
        win_rate: metrics.win_rate,
        growth: growthPercentage(session.starting_balance, latest_balance),
        duration_ms: sessionDuration(session, options.now ?? Date.now()),
        latest_balance: isNumber(latest_balance) ? latest_balance : null,
        open_trades: metrics.open,
    };
};

export const findActiveSession = (sessions: TJournalSession[], account: string): TJournalSession | null =>
    sessions.find(session => session.account === account && session.status === 'active') ?? null;

export const createSession = (input: {
    account: string;
    currency: string;
    starting_balance: number | null;
    starting_balance_source: TBalanceSource;
    now: number;
    id: string;
}): TJournalSession => ({
    id: input.id,
    account: input.account,
    currency: input.currency,
    status: 'active',
    started_at: input.now,
    ended_at: null,
    starting_balance: input.starting_balance,
    starting_balance_source: input.starting_balance_source,
    ending_balance: null,
    ending_balance_source: 'unavailable',
});

export const closeSession = (
    session: TJournalSession,
    input: { ending_balance: number | null; ending_balance_source: TBalanceSource; now: number }
): TJournalSession => ({
    ...session,
    status: 'completed',
    ended_at: input.now,
    ending_balance: input.ending_balance,
    ending_balance_source: input.ending_balance_source,
});

export type TJournalFilters = {
    from?: string;
    to?: string;
    market?: string;
    contract_type?: string;
    source?: string;
    session_id?: string;
};

const dayStart = (text: string): number | null => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
    if (!match) return null;
    const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 0, 0, 0, 0);
    return Number.isNaN(date.getTime()) ? null : date.getTime();
};

const dayEnd = (text: string): number | null => {
    const start = dayStart(text);
    if (start === null) return null;
    const date = new Date(start);
    date.setHours(23, 59, 59, 999);
    return date.getTime();
};

export const filterTrades = (trades: TJournalTrade[], filters: TJournalFilters): TJournalTrade[] => {
    const from = filters.from ? dayStart(filters.from) : null;
    const to = filters.to ? dayEnd(filters.to) : null;

    return trades.filter(trade => {
        const at = trade.exit_at ?? trade.entry_at;
        if (from !== null && at < from) return false;
        if (to !== null && at > to) return false;
        if (filters.market && filters.market !== 'all' && trade.symbol !== filters.market) return false;
        if (filters.contract_type && filters.contract_type !== 'all' && trade.contract_type !== filters.contract_type)
            return false;
        if (filters.source && filters.source !== 'all' && trade.source !== filters.source) return false;
        if (filters.session_id && filters.session_id !== 'all' && trade.session_id !== filters.session_id) return false;
        return true;
    });
};

export const uniqueSorted = (values: string[]): string[] =>
    Array.from(new Set(values.filter(value => !!value))).sort((a, b) => a.localeCompare(b));

export type TCumulativePoint = { at: number; value: number; trade_id: string };

export const cumulativeSeries = (trades: TJournalTrade[]): TCumulativePoint[] => {
    const points: TCumulativePoint[] = [];
    let total = 0;
    [...trades]
        .filter(trade => isCompletedOutcome(trade.outcome) && isNumber(trade.profit))
        .sort((a, b) => (a.exit_at ?? a.entry_at) - (b.exit_at ?? b.entry_at))
        .forEach(trade => {
            total += trade.profit as number;
            points.push({ at: trade.exit_at ?? trade.entry_at, value: roundMoney(total), trade_id: trade.id });
        });
    return points;
};

export type TDailyPoint = { date: string; pl: number; trades: number; wins: number; losses: number };

export const dayKey = (timestamp: number): string => {
    const date = new Date(timestamp);
    const month = `${date.getMonth() + 1}`.padStart(2, '0');
    const day = `${date.getDate()}`.padStart(2, '0');
    return `${date.getFullYear()}-${month}-${day}`;
};

export const dailyPerformance = (trades: TJournalTrade[]): TDailyPoint[] => {
    const map = new Map<string, TDailyPoint>();
    trades.forEach(trade => {
        if (!isCompletedOutcome(trade.outcome) || !isNumber(trade.profit)) return;
        const key = dayKey(trade.exit_at ?? trade.entry_at);
        const point = map.get(key) ?? { date: key, pl: 0, trades: 0, wins: 0, losses: 0 };
        point.pl = roundMoney(point.pl + trade.profit);
        point.trades += 1;
        if (trade.outcome === 'won') point.wins += 1;
        if (trade.outcome === 'lost') point.losses += 1;
        map.set(key, point);
    });
    return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
};

export type TGroupPerformance = {
    key: string;
    label: string;
    trades: number;
    wins: number;
    losses: number;
    pl: number;
    win_rate: number | null;
};

export const performanceBy = (trades: TJournalTrade[], key: 'symbol' | 'contract_type'): TGroupPerformance[] => {
    const map = new Map<string, TGroupPerformance>();
    trades.forEach(trade => {
        if (!isCompletedOutcome(trade.outcome)) return;
        const group_key = trade[key] || 'Unknown';
        const group = map.get(group_key) ?? {
            key: group_key,
            label: group_key,
            trades: 0,
            wins: 0,
            losses: 0,
            pl: 0,
            win_rate: null,
        };
        group.trades += 1;
        if (trade.outcome === 'won') group.wins += 1;
        if (trade.outcome === 'lost') group.losses += 1;
        if (isNumber(trade.profit)) group.pl = roundMoney(group.pl + trade.profit);
        map.set(group_key, group);
    });

    return Array.from(map.values())
        .map(group => ({
            ...group,
            win_rate:
                group.wins + group.losses > 0
                    ? Math.round((group.wins / (group.wins + group.losses)) * 10000) / 100
                    : null,
        }))
        .sort((a, b) => b.pl - a.pl || a.label.localeCompare(b.label));
};

export const escapeCsvValue = (value: unknown): string => {
    if (value === null || value === undefined) return '';
    let text = String(value);
    // Spreadsheet formula injection guard.
    if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
    return text;
};

export const toCsv = (headers: string[], rows: unknown[][]): string =>
    [headers, ...rows].map(row => row.map(escapeCsvValue).join(',')).join('\r\n');

export const isoTime = (timestamp: number | null): string =>
    isNumber(timestamp) ? new Date(timestamp).toISOString() : '';

export const tradesToCsv = (trades: TJournalTrade[]): string =>
    toCsv(
        [
            'trade_id',
            'deriv_contract_id',
            'account',
            'currency',
            'market',
            'contract_type',
            'buy_price',
            'payout',
            'profit_loss',
            'entry_time_utc',
            'exit_time_utc',
            'outcome',
            'source',
            'verified',
            'session_id',
            'notes',
            'tags',
        ],
        trades.map(trade => [
            trade.id,
            trade.contract_id,
            trade.account,
            trade.currency,
            trade.symbol,
            trade.contract_type,
            trade.buy_price,
            trade.payout,
            trade.profit,
            isoTime(trade.entry_at),
            isoTime(trade.exit_at),
            OUTCOME_LABELS[trade.outcome],
            SOURCE_LABELS[trade.source],
            trade.verified ? 'yes' : 'no',
            trade.session_id,
            trade.notes,
            trade.tags.join(' '),
        ])
    );

export const sessionsToCsv = (summaries: TSessionSummary[]): string =>
    toCsv(
        [
            'session_id',
            'account',
            'currency',
            'status',
            'start_time_utc',
            'end_time_utc',
            'starting_balance',
            'starting_balance_source',
            'ending_balance',
            'ending_balance_source',
            'realised_profit_loss',
            'completed_trades',
            'wins',
            'losses',
            'win_rate_percent',
            'growth_percent',
            'duration_seconds',
        ],
        summaries.map(summary => [
            summary.session.id,
            summary.session.account,
            summary.session.currency,
            summary.session.status,
            isoTime(summary.session.started_at),
            isoTime(summary.session.ended_at),
            summary.session.starting_balance,
            BALANCE_SOURCE_LABELS[summary.session.starting_balance_source],
            summary.session.ending_balance,
            BALANCE_SOURCE_LABELS[summary.session.ending_balance_source],
            summary.realised_pl,
            summary.completed,
            summary.wins,
            summary.losses,
            summary.win_rate,
            summary.growth,
            Math.round(summary.duration_ms / 1000),
        ])
    );

export const formatDuration = (milliseconds: number): string => {
    if (!isNumber(milliseconds) || milliseconds <= 0) return '0s';
    const total_seconds = Math.floor(milliseconds / 1000);
    const days = Math.floor(total_seconds / 86400);
    const hours = Math.floor((total_seconds % 86400) / 3600);
    const minutes = Math.floor((total_seconds % 3600) / 60);
    const seconds = total_seconds % 60;
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    if (minutes > 0) return `${minutes}m ${seconds}s`;
    return `${seconds}s`;
};

export const formatDay = (timestamp: number): string => new Date(timestamp).toLocaleDateString();

export const formatDateTime = (timestamp: number | null): string =>
    isNumber(timestamp)
        ? new Date(timestamp).toLocaleString(undefined, {
              year: 'numeric',
              month: 'short',
              day: '2-digit',
              hour: '2-digit',
              minute: '2-digit',
          })
        : '—';

export const outcomeFromOpenContract = (contract: { is_sold?: unknown; status?: unknown }): TTradeOutcome => {
    if (contract?.is_sold !== true) return 'open';
    if (contract.status === 'won') return 'won';
    if (contract.status === 'lost') return 'lost';
    return 'sold';
};

type TContractLike = {
    contract_id?: unknown;
    is_sold?: unknown;
    status?: unknown;
    profit?: unknown;
    buy_price?: unknown;
    payout?: unknown;
    symbol?: unknown;
    contract_type?: unknown;
    purchase_time?: unknown;
    sell_time?: unknown;
    date_expiry?: unknown;
    current_spot?: unknown;
    entry_spot?: unknown;
};

const timeToMs = (value: unknown): number | null => {
    const number = numberOrNull(value);
    if (number === null || number <= 0) return null;
    return number > 1e12 ? number : number * 1000;
};

/**
 * Merges a real Deriv contract update into a stored trade.
 *
 * - An open contract never becomes Won or Lost before Deriv says it is sold.
 * - A settled result is never downgraded back to Open by a late message.
 * - The same update twice returns the same object, so the caller can skip a save.
 */
export const mergeContractUpdate = (trade: TJournalTrade, contract: TContractLike, now: number): TJournalTrade => {
    const outcome = outcomeFromOpenContract(contract);
    const settled = outcome !== 'open';
    const keeps_result = isCompletedOutcome(trade.outcome) && !settled;

    const next_outcome = keeps_result ? trade.outcome : outcome;
    const profit = isCompletedOutcome(next_outcome) ? (numberOrNull(contract.profit) ?? trade.profit) : null;
    const exit_at = isCompletedOutcome(next_outcome)
        ? (trade.exit_at ?? timeToMs(contract.sell_time) ?? timeToMs(contract.date_expiry) ?? now)
        : null;

    const next: TJournalTrade = {
        ...trade,
        symbol: typeof contract.symbol === 'string' && contract.symbol ? contract.symbol : trade.symbol,
        contract_type:
            typeof contract.contract_type === 'string' && contract.contract_type
                ? contract.contract_type
                : trade.contract_type,
        buy_price: numberOrNull(contract.buy_price) ?? trade.buy_price,
        payout: numberOrNull(contract.payout) ?? trade.payout,
        profit,
        entry_at: timeToMs(contract.purchase_time) ?? trade.entry_at,
        exit_at,
        outcome: next_outcome,
        updated_at: now,
    };

    const unchanged =
        next.outcome === trade.outcome &&
        next.profit === trade.profit &&
        next.payout === trade.payout &&
        next.buy_price === trade.buy_price &&
        next.exit_at === trade.exit_at &&
        next.symbol === trade.symbol &&
        next.contract_type === trade.contract_type;
    return unchanged ? trade : next;
};

export const normaliseTags = (input: string): string[] =>
    Array.from(
        new Set(
            input
                .split(',')
                .map(tag => tag.trim().slice(0, 24))
                .filter(Boolean)
        )
    ).slice(0, 12);

export const makeJournalId = (prefix: string, now = Date.now(), random = Math.random()): string =>
    `${prefix}_${now.toString(36)}_${random.toString(36).slice(2, 8)}`;
