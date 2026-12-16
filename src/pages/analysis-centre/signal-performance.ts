import React from 'react';

/**
 * Signal performance history. Only real Deriv purchases and their real settlement
 * updates are stored here. Expired or unexecuted signals never count as trades.
 */

export const SIGNAL_PERFORMANCE_KEY = 'davies-signal-performance';
export const SIGNAL_PERFORMANCE_EVENT = 'davies:signal-performance';

export type TSignalPerformanceRecord = {
    signal_key: string;
    signal_id: string;
    symbol: string;
    market_name: string;
    contract_type: string;
    strength: string;
    direction: string;
    account: string;
    currency: string;
    contract_id: number;
    stake: number;
    profit: number | null;
    outcome: 'open' | 'won' | 'lost' | 'unknown';
    generated_at: number;
    executed_at: number;
    settled_at: number | null;
};

type TStore = {
    generated_keys: string[];
    records: TSignalPerformanceRecord[];
};

const emptyStore = (): TStore => ({ generated_keys: [], records: [] });

const read = (): TStore => {
    try {
        const raw = window.localStorage.getItem(SIGNAL_PERFORMANCE_KEY);
        if (!raw) return emptyStore();
        const parsed = JSON.parse(raw) as Partial<TStore>;
        return {
            generated_keys: Array.isArray(parsed.generated_keys)
                ? parsed.generated_keys.filter((key): key is string => typeof key === 'string')
                : [],
            records: Array.isArray(parsed.records)
                ? parsed.records.filter(
                      record =>
                          record &&
                          typeof record.contract_id === 'number' &&
                          typeof record.signal_id === 'string' &&
                          Number.isFinite(record.executed_at)
                  )
                : [],
        };
    } catch {
        return emptyStore();
    }
};

const write = (store: TStore): void => {
    try {
        window.localStorage.setItem(SIGNAL_PERFORMANCE_KEY, JSON.stringify(store));
    } catch {
        // The session data still exists in memory in the caller.
    }
    window.dispatchEvent(new CustomEvent(SIGNAL_PERFORMANCE_EVENT));
};

export const signalRunKey = (signal: { id: string; generated_at: number }): string =>
    `${signal.id}@${signal.generated_at}`;

export const recordSignalGenerated = (signal: { id: string; generated_at: number }): void => {
    const store = read();
    const key = signalRunKey(signal);
    if (store.generated_keys.includes(key)) return;
    store.generated_keys = [...store.generated_keys, key].slice(-2000);
    write(store);
};

type TExecutedInput = {
    id: string;
    symbol: string;
    market_name: string;
    contract_type: string;
    strength: string;
    direction: string;
    generated_at: number;
    account: string;
    currency: string;
    contract_id: number;
    stake: number;
    now?: number;
};

export const recordSignalExecution = (input: TExecutedInput): void => {
    const store = read();
    if (store.records.some(record => record.contract_id === input.contract_id)) return;
    const record: TSignalPerformanceRecord = {
        signal_key: signalRunKey(input),
        signal_id: input.id,
        symbol: input.symbol,
        market_name: input.market_name,
        contract_type: input.contract_type,
        strength: input.strength,
        direction: input.direction,
        account: input.account,
        currency: input.currency,
        contract_id: input.contract_id,
        stake: input.stake,
        profit: null,
        outcome: 'open',
        generated_at: input.generated_at,
        executed_at: input.now ?? Date.now(),
        settled_at: null,
    };
    store.records = [record, ...store.records].slice(0, 2000);
    write(store);
};

export const recordSignalOutcome = (
    contract_id: number,
    outcome: 'won' | 'lost' | 'unknown',
    profit: number | null,
    now = Date.now()
): void => {
    const store = read();
    const index = store.records.findIndex(record => record.contract_id === contract_id);
    if (index === -1) return;
    const current = store.records[index];
    if (current.outcome === 'won' || current.outcome === 'lost') return;
    store.records[index] = { ...current, outcome, profit, settled_at: now };
    write(store);
};

export type TSignalPerformanceGroup = {
    key: string;
    generated: number;
    executed: number;
    won: number;
    lost: number;
    win_rate: number | null;
};

export type TSignalPerformanceStats = {
    generated: number;
    executed: number;
    settled: number;
    won: number;
    lost: number;
    win_rate: number | null;
    by_market: TSignalPerformanceGroup[];
    by_contract: TSignalPerformanceGroup[];
    by_strength: TSignalPerformanceGroup[];
};

const groupRecords = (
    records: TSignalPerformanceRecord[],
    generated_counts: Record<string, number>,
    key_of: (record: TSignalPerformanceRecord) => string
): TSignalPerformanceGroup[] => {
    const map = new Map<string, TSignalPerformanceGroup>();
    const keys = new Set<string>([...Object.keys(generated_counts), ...records.map(key_of)]);
    keys.forEach(key => {
        map.set(key, { key, generated: generated_counts[key] ?? 0, executed: 0, won: 0, lost: 0, win_rate: null });
    });
    records.forEach(record => {
        const key = key_of(record);
        const group = map.get(key)!;
        group.executed += 1;
        if (record.outcome === 'won') group.won += 1;
        if (record.outcome === 'lost') group.lost += 1;
    });
    map.forEach(group => {
        const settled = group.won + group.lost;
        group.win_rate = settled ? (group.won / settled) * 100 : null;
    });
    return Array.from(map.values()).sort(
        (a, b) => b.executed - a.executed || b.generated - a.generated || a.key.localeCompare(b.key)
    );
};

export const calculatePerformanceStats = (): TSignalPerformanceStats => {
    const store = read();
    const records = store.records;
    const generated_counts = {
        market: {} as Record<string, number>,
        contract: {} as Record<string, number>,
        strength: {} as Record<string, number>,
    };
    store.generated_keys.forEach(key => {
        const prefix = key.split('@')[0];
        const [symbol, contract_type] = prefix.split(':');
        if (!symbol || !contract_type) return;
        generated_counts.market[symbol] = (generated_counts.market[symbol] ?? 0) + 1;
        generated_counts.contract[contract_type] = (generated_counts.contract[contract_type] ?? 0) + 1;
    });

    // Strength is stored on the executed record. Generated keys do not carry it.
    const won = records.filter(record => record.outcome === 'won').length;
    const lost = records.filter(record => record.outcome === 'lost').length;
    const settled = won + lost;
    return {
        generated: store.generated_keys.length,
        executed: records.length,
        settled,
        won,
        lost,
        win_rate: settled ? (won / settled) * 100 : null,
        by_market: groupRecords(records, generated_counts.market, record => record.market_name || record.symbol),
        by_contract: groupRecords(records, generated_counts.contract, record => record.contract_type),
        by_strength: groupRecords(records, generated_counts.strength, record => record.strength),
    };
};

export const useSignalPerformance = (): TSignalPerformanceStats => {
    const [stats, setStats] = React.useState<TSignalPerformanceStats>(() => calculatePerformanceStats());
    React.useEffect(() => {
        const refresh = () => setStats(calculatePerformanceStats());
        window.addEventListener(SIGNAL_PERFORMANCE_EVENT, refresh);
        window.addEventListener('storage', refresh);
        return () => {
            window.removeEventListener(SIGNAL_PERFORMANCE_EVENT, refresh);
            window.removeEventListener('storage', refresh);
        };
    }, []);
    return stats;
};
