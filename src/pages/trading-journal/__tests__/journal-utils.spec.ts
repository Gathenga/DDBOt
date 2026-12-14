import {
    calculateTradeMetrics,
    closeSession,
    createSession,
    cumulativeSeries,
    dailyPerformance,
    escapeCsvValue,
    filterTrades,
    findActiveSession,
    formatDuration,
    growthPercentage,
    makeJournalId,
    mergeContractUpdate,
    normaliseTags,
    outcomeFromOpenContract,
    parseJournal,
    performanceBy,
    serialiseJournal,
    sessionDuration,
    sessionsToCsv,
    summariseSession,
    TJournalSession,
    TJournalTrade,
    tradesToCsv,
    uniqueSorted,
} from '../journal-utils';

const trade = (overrides: Partial<TJournalTrade> = {}): TJournalTrade => ({
    id: 'trd_1',
    account: 'CR123',
    currency: 'USD',
    contract_id: 1001,
    symbol: '1HZ100V',
    contract_type: 'CALL',
    buy_price: 10,
    payout: 19,
    profit: 9,
    entry_at: Date.parse('2026-12-01T10:00:00Z'),
    exit_at: Date.parse('2026-12-01T10:05:00Z'),
    outcome: 'won',
    source: 'manual-trader',
    verified: true,
    notes: '',
    tags: [],
    session_id: 'sess_1',
    updated_at: Date.parse('2026-12-01T10:05:00Z'),
    ...overrides,
});

const session = (overrides: Partial<TJournalSession> = {}): TJournalSession => ({
    id: 'sess_1',
    account: 'CR123',
    currency: 'USD',
    status: 'active',
    started_at: Date.parse('2026-12-01T09:00:00Z'),
    ended_at: null,
    starting_balance: 1000,
    starting_balance_source: 'deriv',
    ending_balance: null,
    ending_balance_source: 'unavailable',
    ...overrides,
});

describe('journal storage parsing', () => {
    it('returns an empty journal for missing or broken text', () => {
        expect(parseJournal(null, 'CR123')).toEqual({ version: 1, sessions: [], trades: [] });
        expect(parseJournal('not json', 'CR123').trades).toEqual([]);
        expect(parseJournal('{"trades":"nope"}', 'CR123').trades).toEqual([]);
    });

    it('drops broken records and keeps valid ones', () => {
        const raw = JSON.stringify({
            trades: [trade(), { id: 'bad' }, null, { ...trade({ id: 'trd_2', account: 'CR999' }) }],
            sessions: [session(), { id: 'sess_bad' }],
        });
        const data = parseJournal(raw, 'CR123');
        expect(data.trades).toHaveLength(1);
        expect(data.trades[0].id).toBe('trd_1');
        expect(data.sessions).toHaveLength(1);
    });

    it('never returns another account record', () => {
        const raw = serialiseJournal({
            version: 1,
            sessions: [session({ id: 'sess_other', account: 'CR999' })],
            trades: [trade({ id: 'trd_other', account: 'CR999' })],
        });
        const data = parseJournal(raw, 'CR123');
        expect(data.trades).toEqual([]);
        expect(data.sessions).toEqual([]);
    });

    it('normalises unknown outcomes and sources instead of trusting them', () => {
        const raw = JSON.stringify({ trades: [{ ...trade(), outcome: 'magic', source: 'hack' }] });
        const data = parseJournal(raw, 'CR123');
        expect(data.trades[0].outcome).toBe('unknown');
        expect(data.trades[0].source).toBe('manual-entry');
    });
});

describe('journal sessions', () => {
    it('creates an active session with the given balance source', () => {
        const created = createSession({
            account: 'CR123',
            currency: 'USD',
            starting_balance: 500,
            starting_balance_source: 'manual',
            now: 1000,
            id: 'sess_9',
        });
        expect(created.status).toBe('active');
        expect(created.starting_balance).toBe(500);
        expect(created.starting_balance_source).toBe('manual');
        expect(created.ended_at).toBeNull();
    });

    it('finds only the active session of the account', () => {
        const sessions = [session({ id: 's1', account: 'CR123' }), session({ id: 's2', account: 'CR999' })];
        expect(findActiveSession(sessions, 'CR123')?.id).toBe('s1');
        expect(findActiveSession(sessions, 'CR000')).toBeNull();
    });

    it('closes a session once and keeps both balances', () => {
        const closed = closeSession(session(), {
            ending_balance: 1080,
            ending_balance_source: 'deriv',
            now: 2000,
        });
        expect(closed.status).toBe('completed');
        expect(closed.ended_at).toBe(2000);
        expect(closed.ending_balance).toBe(1080);
        expect(closed.ending_balance_source).toBe('deriv');
    });

    it('summarises only the trades of the session and its account', () => {
        const trades = [
            trade({ id: 'a', profit: 9, outcome: 'won' }),
            trade({ id: 'b', profit: -10, outcome: 'lost' }),
            trade({ id: 'c', profit: null, outcome: 'open' }),
            trade({ id: 'd', profit: 50, outcome: 'won', session_id: 'sess_other' }),
        ];
        const summary = summariseSession(session(), trades, { now: Date.parse('2026-12-01T10:00:00Z') });
        expect(summary.completed).toBe(2);
        expect(summary.wins).toBe(1);
        expect(summary.losses).toBe(1);
        expect(summary.realised_pl).toBe(-1);
        expect(summary.win_rate).toBe(50);
        expect(summary.open_trades).toBe(1);
        expect(summary.duration_ms).toBe(60 * 60 * 1000);
    });

    it('computes growth from the starting balance only', () => {
        const summary = summariseSession(session(), [trade()], { latest_balance: 1100 });
        expect(summary.growth).toBe(10);
        expect(summariseSession(session({ starting_balance: 0 }), [trade()], { latest_balance: 50 }).growth).toBeNull();
        expect(summariseSession(session({ starting_balance: null }), [trade()], { latest_balance: 50 }).growth).toBeNull();
    });

    it('measures session duration safely', () => {
        expect(sessionDuration({ started_at: 1000, ended_at: 61000 })).toBe(60000);
        expect(sessionDuration({ started_at: 5000, ended_at: null }, 8000)).toBe(3000);
        expect(sessionDuration({ started_at: 5000, ended_at: 4000 })).toBe(0);
    });
});

describe('journal trade metrics', () => {
    it('uses won ÷ (won + lost) for the win rate', () => {
        const metrics = calculateTradeMetrics([
            trade({ id: 'a', outcome: 'won', profit: 5 }),
            trade({ id: 'b', outcome: 'won', profit: 7 }),
            trade({ id: 'c', outcome: 'lost', profit: -4 }),
            trade({ id: 'd', outcome: 'open', profit: null }),
        ]);
        expect(metrics.wins).toBe(2);
        expect(metrics.losses).toBe(1);
        expect(metrics.open).toBe(1);
        expect(metrics.win_rate).toBeCloseTo(66.67, 1);
        expect(metrics.decided).toBe(3);
    });

    it('sums realised results, not payouts', () => {
        const metrics = calculateTradeMetrics([
            trade({ id: 'a', profit: 9, payout: 1000 }),
            trade({ id: 'b', profit: -10, payout: 990 }),
        ]);
        expect(metrics.realised_pl).toBe(-1);
        expect(metrics.completed).toBe(2);
    });

    it('calculates average win, average loss and the extremes', () => {
        const metrics = calculateTradeMetrics([
            trade({ id: 'a', profit: 10 }),
            trade({ id: 'b', profit: 20 }),
            trade({ id: 'c', outcome: 'lost', profit: -5 }),
            trade({ id: 'd', outcome: 'lost', profit: -15 }),
        ]);
        expect(metrics.average_win).toBe(15);
        expect(metrics.average_loss).toBe(-10);
        expect(metrics.largest_win).toBe(20);
        expect(metrics.largest_loss).toBe(-15);
    });

    it('counts a sold contract as closed but not as a win or loss', () => {
        const metrics = calculateTradeMetrics([
            trade({ id: 'a', outcome: 'sold', profit: 2 }),
            trade({ id: 'b', outcome: 'lost', profit: -3 }),
        ]);
        expect(metrics.completed).toBe(2);
        expect(metrics.sold).toBe(1);
        expect(metrics.win_rate).toBe(0);
    });

    it('never adds another currency to the totals', () => {
        const metrics = calculateTradeMetrics(
            [trade({ id: 'a', profit: 10 }), trade({ id: 'b', profit: 100, currency: 'EUR' })],
            'USD'
        );
        expect(metrics.realised_pl).toBe(10);
        expect(metrics.other_currency_count).toBe(1);
        expect(metrics.total).toBe(1);
    });

    it('returns empty metrics for no trades', () => {
        const metrics = calculateTradeMetrics([]);
        expect(metrics.realised_pl).toBe(0);
        expect(metrics.win_rate).toBeNull();
        expect(metrics.average_win).toBeNull();
        expect(metrics.largest_loss).toBeNull();
    });

    it('handles a zero starting balance', () => {
        expect(growthPercentage(0, 100)).toBeNull();
        expect(growthPercentage(null, 100)).toBeNull();
        expect(growthPercentage(100, null)).toBeNull();
        expect(growthPercentage(100, 100)).toBe(0);
        expect(growthPercentage(100, 80)).toBe(-20);
    });
});

describe('journal contract merge', () => {
    it('reads the real outcome from a Deriv contract', () => {
        expect(outcomeFromOpenContract({ is_sold: false, status: 'open' })).toBe('open');
        expect(outcomeFromOpenContract({ is_sold: true, status: 'won' })).toBe('won');
        expect(outcomeFromOpenContract({ is_sold: true, status: 'lost' })).toBe('lost');
        expect(outcomeFromOpenContract({ is_sold: true, status: 'sold' })).toBe('sold');
        expect(outcomeFromOpenContract({})).toBe('open');
    });

    it('keeps an open contract open and does not store a floating profit', () => {
        const next = mergeContractUpdate(
            trade({ outcome: 'open', profit: null, exit_at: null }),
            { contract_id: 1001, is_sold: false, status: 'open', profit: 3.5, payout: 19 },
            5000
        );
        expect(next.outcome).toBe('open');
        expect(next.profit).toBeNull();
        expect(next.exit_at).toBeNull();
        expect(next.payout).toBe(19);
    });

    it('sets a settled result with profit and exit time', () => {
        const next = mergeContractUpdate(
            trade({ outcome: 'open', profit: null, exit_at: null }),
            { contract_id: 1001, is_sold: true, status: 'won', profit: 9, sell_time: 1764580000 },
            5000
        );
        expect(next.outcome).toBe('won');
        expect(next.profit).toBe(9);
        expect(next.exit_at).toBe(1764580000000);
    });

    it('never downgrades a settled trade to open', () => {
        const settled = trade({ outcome: 'lost', profit: -10 });
        const next = mergeContractUpdate(settled, { contract_id: 1001, is_sold: false, status: 'open' }, 9000);
        expect(next.outcome).toBe('lost');
        expect(next.profit).toBe(-10);
    });

    it('returns the same object for a repeated update', () => {
        const current = trade({ outcome: 'won', profit: 9 });
        const same = mergeContractUpdate(
            current,
            { contract_id: 1001, is_sold: true, status: 'won', profit: 9, sell_time: current.exit_at! / 1000 },
            current.exit_at!
        );
        expect(same).toBe(current);
    });
});

describe('journal filters and series', () => {
    const trades = [
        trade({ id: 'a', entry_at: Date.parse('2026-12-01T10:00:00Z'), exit_at: Date.parse('2026-12-01T10:05:00Z'), profit: 10 }),
        trade({ id: 'b', entry_at: Date.parse('2026-12-02T10:00:00Z'), exit_at: Date.parse('2026-12-02T10:05:00Z'), profit: -4, outcome: 'lost' }),
        trade({ id: 'c', entry_at: Date.parse('2026-12-03T10:00:00Z'), exit_at: Date.parse('2026-12-03T10:05:00Z'), profit: 6, source: 'bot-builder', symbol: 'R_10' }),
    ];

    it('filters by source, market, session and contract type', () => {
        expect(filterTrades(trades, { source: 'bot-builder' }).map(item => item.id)).toEqual(['c']);
        expect(filterTrades(trades, { market: '1HZ100V' }).map(item => item.id)).toEqual(['a', 'b']);
        expect(filterTrades(trades, { contract_type: 'CALL', session_id: 'sess_1' })).toHaveLength(3);
        expect(filterTrades(trades, { session_id: 'sess_none' })).toHaveLength(0);
    });

    it('filters by a local date range including the last day', () => {
        const result = filterTrades(trades, { from: '2026-12-02', to: '2026-12-03' });
        expect(result.map(item => item.id)).toEqual(['b', 'c']);
    });

    it('builds a cumulative series of realised results', () => {
        const series = cumulativeSeries(trades);
        expect(series.map(point => point.value)).toEqual([10, 6, 12]);
        expect(series[2].trade_id).toBe('c');
    });

    it('groups daily results by local day', () => {
        const daily = dailyPerformance(trades);
        expect(daily).toHaveLength(3);
        expect(daily[1]).toMatchObject({ pl: -4, trades: 1, wins: 0, losses: 1 });
    });

    it('groups performance by market and sorts by net result', () => {
        const groups = performanceBy(trades, 'symbol');
        expect(groups[0].key).toBe('1HZ100V');
        expect(groups[0].pl).toBe(6);
        expect(groups[0].win_rate).toBe(50);
    });

    it('sorts and deduplicates filter values', () => {
        const values = uniqueSorted(['b', 'a', 'b', '', 'A']);
        expect(values).toHaveLength(3);
        expect(values).toContain('a');
        expect(values).toContain('A');
        expect(values).toContain('b');
        expect(values).not.toContain('');
    });
});

describe('journal CSV export', () => {
    it('escapes commas, quotes and new lines', () => {
        expect(escapeCsvValue('plain')).toBe('plain');
        expect(escapeCsvValue('a,b')).toBe('"a,b"');
        expect(escapeCsvValue('say "hi"')).toBe('"say ""hi"""');
        expect(escapeCsvValue('line\nnext')).toBe('"line\nnext"');
        expect(escapeCsvValue(null)).toBe('');
    });

    it('blocks spreadsheet formulas', () => {
        expect(escapeCsvValue('=1+1')).toBe("'=1+1");
        expect(escapeCsvValue('@cmd')).toBe("'@cmd");
    });

    it('writes trades with a header, currency and ISO times', () => {
        const csv = tradesToCsv([trade({ notes: 'note, with comma', tags: ['a', 'b'] })]);
        const lines = csv.split('\r\n');
        expect(lines[0]).toContain('deriv_contract_id');
        expect(lines[0]).toContain('currency');
        expect(lines[1]).toContain('2026-12-01T10:00:00.000Z');
        expect(lines[1]).toContain('"note, with comma"');
        expect(lines[1]).toContain('USD');
    });

    it('writes sessions with percent growth and sources', () => {
        const summaries = [
            summariseSession(
                session({ status: 'completed', ended_at: Date.parse('2026-12-01T10:00:00Z'), ending_balance: 1100, ending_balance_source: 'deriv' }),
                [trade()]
            ),
        ];
        const csv = sessionsToCsv(summaries);
        const line = csv.split('\r\n')[1];
        expect(line).toContain('completed');
        expect(line).toContain('10');
        expect(line).toContain('From Deriv');
    });
});

describe('journal small helpers', () => {
    it('formats a duration in plain words', () => {
        expect(formatDuration(0)).toBe('0s');
        expect(formatDuration(45000)).toBe('45s');
        expect(formatDuration(90 * 60 * 1000)).toBe('1h 30m');
        expect(formatDuration(2 * 86400000 + 3600000)).toBe('2d 1h');
    });

    it('normalises tags', () => {
        expect(normaliseTags(' a, b ,, a ')).toEqual(['a', 'b']);
        expect(normaliseTags('')).toEqual([]);
    });

    it('makes ids with the expected prefix', () => {
        expect(makeJournalId('trd', 1234, 0.5)).toMatch(/^trd_/);
    });
});
