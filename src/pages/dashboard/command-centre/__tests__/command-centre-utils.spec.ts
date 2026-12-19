import {
    DEFAULT_LAYOUT,
    loadLayout,
    moveWidget,
    normalizeLayout,
    resetLayout,
    saveLayout,
    toggleWidget,
} from '../command-centre-layout';
import {
    appendBalanceSample,
    buildCumulativeProfit,
    buildDailyPerformance,
    calculateSessionStats,
    convertAmount,
    describeFreshness,
    filterTradesByRange,
    formatAmount,
    formatSignedAmount,
    type TRates,
} from '../command-centre-utils';

const now = new Date('2026-12-12T12:00:00Z');

const trade = (profit: number, date: string, is_open = false) => ({ profit, date, is_open });

describe('command centre statistics', () => {
    it('returns empty statistics when no trades exist', () => {
        const stats = calculateSessionStats([]);
        expect(stats.total).toBe(0);
        expect(stats.win_rate).toBeNull();
        expect(stats.net).toBe(0);
    });

    it('calculates wins, losses, gross values and drawdown', () => {
        const stats = calculateSessionStats([
            trade(10, '2026-12-12T08:00:00Z'),
            trade(-4, '2026-12-12T08:10:00Z'),
            trade(20, '2026-12-12T08:20:00Z'),
            trade(-8, '2026-12-12T08:30:00Z'),
        ]);

        expect(stats.total).toBe(4);
        expect(stats.wins).toBe(2);
        expect(stats.losses).toBe(2);
        expect(stats.win_rate).toBe(50);
        expect(stats.net).toBe(18);
        expect(stats.gross_profit).toBe(30);
        expect(stats.gross_loss).toBe(-12);
        expect(stats.largest_win).toBe(20);
        expect(stats.largest_loss).toBe(-8);
        expect(stats.max_drawdown).toBe(8);
    });

    it('ignores open trades', () => {
        const stats = calculateSessionStats([
            trade(5, '2026-12-12T08:00:00Z'),
            trade(99, '2026-12-12T08:10:00Z', true),
        ]);
        expect(stats.total).toBe(1);
        expect(stats.net).toBe(5);
    });

    it('filters by today and by seven days', () => {
        const trades = [
            trade(1, '2026-12-12T09:00:00Z'),
            trade(2, '2026-12-11T09:00:00Z'),
            trade(3, '2026-11-01T09:00:00Z'),
        ];

        expect(filterTradesByRange(trades, 'today', now)).toHaveLength(1);
        expect(filterTradesByRange(trades, '7d', now)).toHaveLength(2);
        expect(filterTradesByRange(trades, 'all', now)).toHaveLength(3);
    });

    it('builds daily buckets and cumulative profit', () => {
        const trades = [trade(5, '2026-12-12T09:00:00Z'), trade(-2, '2026-12-12T10:00:00Z')];
        const daily = buildDailyPerformance(trades, 'today', now);
        expect(daily).toHaveLength(1);
        expect(daily[0].profit).toBe(3);
        expect(daily[0].count).toBe(2);
        expect(buildCumulativeProfit(trades)).toEqual([5, 3]);
    });
});

describe('currency conversion', () => {
    const rates: TRates = { per_usd: { USD: 1, KES: 130, EUR: 0.9, GBP: 0.78 }, updated_at: 1, status: 'ready' };

    it('converts between real rates', () => {
        expect(convertAmount(10, 'USD', 'KES', rates)).toBe(1300);
        expect(convertAmount(130, 'KES', 'USD', rates)).toBeCloseTo(1);
    });

    it('returns null when a rate is missing', () => {
        expect(convertAmount(10, 'USD', 'BTC', rates)).toBeNull();
        expect(convertAmount(10, 'USD', 'USD', rates)).toBe(10);
    });

    it('formats plain and signed values', () => {
        expect(formatAmount(null, 'USD')).toBe('—');
        expect(formatSignedAmount(5, 'USD')).toContain('+');
        expect(formatSignedAmount(-5, 'USD')).toContain('-');
    });
});

describe('balance history sampling', () => {
    it('adds samples but respects the minimum gap', () => {
        const first = appendBalanceSample([], 100, 1000);
        const skipped = appendBalanceSample(first, 101, 2000, 60000);
        const second = appendBalanceSample(skipped, 102, 62000, 60000);

        expect(first).toHaveLength(1);
        expect(skipped).toHaveLength(1);
        expect(second).toHaveLength(2);
    });
});

describe('freshness text', () => {
    it('describes the real age of a tick', () => {
        expect(describeFreshness(null)).toBe('No data');
        expect(describeFreshness(Math.floor(Date.now() / 1000))).toBe('Fresh');
        expect(describeFreshness(Math.floor(Date.now() / 1000) - 120)).toBe('Delayed');
        expect(describeFreshness(Math.floor(Date.now() / 1000) - 900)).toBe('Stale');
    });
});

describe('dashboard layout', () => {
    beforeEach(() => {
        window.localStorage.clear();
    });

    it('normalizes unknown values and fills missing widgets', () => {
        const layout = normalizeLayout({ order: ['charts', 'nope'], hidden: ['charts'], density: 'tiny' });
        expect(layout.order[0]).toBe('charts');
        expect(layout.order).toHaveLength(DEFAULT_LAYOUT.order.length);
        expect(layout.hidden).toEqual(['charts']);
        expect(layout.density).toBe('comfortable');
    });

    it('moves, hides and restores widgets', () => {
        const moved = moveWidget(DEFAULT_LAYOUT, 'charts', -1);
        expect(moved.order.indexOf('charts')).toBe(DEFAULT_LAYOUT.order.indexOf('charts') - 1);

        const hidden = toggleWidget(DEFAULT_LAYOUT, 'activity');
        expect(hidden.hidden).toContain('activity');
        expect(toggleWidget(hidden, 'activity').hidden).not.toContain('activity');

        expect(resetLayout()).toEqual(DEFAULT_LAYOUT);
    });

    it('saves and loads the layout', () => {
        const custom = { ...DEFAULT_LAYOUT, density: 'compact' as const, hidden: ['quick' as const] };
        saveLayout(custom);
        expect(loadLayout()).toEqual(custom);
    });
});
