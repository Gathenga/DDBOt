/**
 * Dashboard widget layout. The user can reorder widgets, hide them, choose
 * compact or comfortable spacing, and restore the default layout.
 */

export const DASHBOARD_WIDGET_IDS = [
    'account',
    'performance',
    'markets',
    'charts',
    'bots',
    'activity',
    'quick',
    'intelligence',
    'system',
] as const;

export type TDashboardWidgetId = (typeof DASHBOARD_WIDGET_IDS)[number];
export type TDashboardDensity = 'comfortable' | 'compact';

export type TDashboardLayout = {
    order: TDashboardWidgetId[];
    hidden: TDashboardWidgetId[];
    density: TDashboardDensity;
};

export const DASHBOARD_LAYOUT_KEY = 'davies-dashboard-layout';

export const DEFAULT_LAYOUT: TDashboardLayout = {
    order: [...DASHBOARD_WIDGET_IDS],
    hidden: [],
    density: 'comfortable',
};

export const WIDGET_LABELS: Record<TDashboardWidgetId, string> = {
    account: 'Account overview',
    performance: 'Trading performance',
    markets: 'Live market centre',
    charts: 'Performance charts',
    bots: 'Bot activity',
    activity: 'Recent trading activity',
    quick: 'Quick access',
    intelligence: 'Market intelligence',
    system: 'Recent system activity',
};

const isWidgetId = (value: unknown): value is TDashboardWidgetId =>
    typeof value === 'string' && (DASHBOARD_WIDGET_IDS as readonly string[]).includes(value);

const getStorage = () => (typeof window === 'undefined' ? null : window.localStorage);

/** Make any stored or partial layout safe and complete. */
export const normalizeLayout = (value: unknown): TDashboardLayout => {
    const source = (value && typeof value === 'object' ? value : {}) as Partial<TDashboardLayout>;

    const order: TDashboardWidgetId[] = [];
    if (Array.isArray(source.order)) {
        source.order.forEach(id => {
            if (isWidgetId(id) && !order.includes(id)) order.push(id);
        });
    }
    DASHBOARD_WIDGET_IDS.forEach(id => {
        if (!order.includes(id)) order.push(id);
    });

    const hidden = Array.isArray(source.hidden) ? source.hidden.filter(isWidgetId) : [];

    return {
        order,
        hidden: [...new Set(hidden)],
        density: source.density === 'compact' ? 'compact' : 'comfortable',
    };
};

export const loadLayout = (): TDashboardLayout => {
    const storage = getStorage();
    if (!storage) return { ...DEFAULT_LAYOUT, order: [...DEFAULT_LAYOUT.order] };

    try {
        const raw = storage.getItem(DASHBOARD_LAYOUT_KEY);
        if (!raw) return { ...DEFAULT_LAYOUT, order: [...DEFAULT_LAYOUT.order] };
        return normalizeLayout(JSON.parse(raw));
    } catch {
        return { ...DEFAULT_LAYOUT, order: [...DEFAULT_LAYOUT.order] };
    }
};

export const saveLayout = (layout: TDashboardLayout) => {
    const storage = getStorage();
    if (!storage) return;
    try {
        storage.setItem(DASHBOARD_LAYOUT_KEY, JSON.stringify(layout));
    } catch {
        // Storage can be blocked. The layout still works for this visit.
    }
};

/** Move one widget up or down. */
export const moveWidget = (
    layout: TDashboardLayout,
    id: TDashboardWidgetId,
    direction: -1 | 1
): TDashboardLayout => {
    const order = [...layout.order];
    const index = order.indexOf(id);
    if (index === -1) return layout;

    const next_index = index + direction;
    if (next_index < 0 || next_index >= order.length) return layout;

    [order[index], order[next_index]] = [order[next_index], order[index]];
    return { ...layout, order };
};

export const toggleWidget = (layout: TDashboardLayout, id: TDashboardWidgetId): TDashboardLayout => {
    const hidden = layout.hidden.includes(id)
        ? layout.hidden.filter(item => item !== id)
        : [...layout.hidden, id];
    return { ...layout, hidden };
};

export const resetLayout = (): TDashboardLayout => ({
    order: [...DEFAULT_LAYOUT.order],
    hidden: [],
    density: 'comfortable',
});
