import { api_base } from '@/external/bot-skeleton';
import {
    beginExecutionSession,
    endExecutionSession,
    getExecutionStatsSnapshotForTests,
    resetExecutionTiming,
} from '../execution-mode';
import { subscribeToLiveTicks, type TLiveTickHandlers } from '../live-ticks';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: { api: null },
}));

const mock_api_base = api_base as unknown as { api: unknown };

type TListener = (message: unknown) => void;

const createApi = () => {
    const listeners = new Set<TListener>();
    const connection_listeners: Record<string, Set<() => void>> = { open: new Set(), close: new Set() };
    const api = {
        send: jest.fn(),
        forget: jest.fn(() => Promise.resolve({ forget: 1 })),
        onMessage: () => ({
            subscribe: (callback: TListener) => {
                listeners.add(callback);
                return { unsubscribe: () => listeners.delete(callback) };
            },
        }),
        connection: {
            readyState: 1,
            addEventListener: (event: string, callback: () => void) => {
                (connection_listeners[event] ??= new Set()).add(callback);
            },
            removeEventListener: (event: string, callback: () => void) => {
                connection_listeners[event]?.delete(callback);
            },
        },
    };
    const emit = (message: unknown) => listeners.forEach(listener => listener({ data: message }));
    const emitConnection = (event: string) => connection_listeners[event]?.forEach(callback => callback());
    return { api, emit, listeners, emitConnection };
};

const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

describe('live tick subscription manager', () => {
    beforeEach(() => {
        endExecutionSession();
        resetExecutionTiming();
        beginExecutionSession();
        mock_api_base.api = null;
        jest.restoreAllMocks();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('shares one server subscription and forgets it only after the last listener leaves', async () => {
        const { api, emit } = createApi();
        api.send.mockResolvedValue({ subscription: { id: 'sub-1' } });
        mock_api_base.api = api;

        const first_ticks: number[] = [];
        const second_ticks: number[] = [];
        const first_statuses: string[] = [];
        const second_statuses: string[] = [];
        const first: TLiveTickHandlers = {
            onTick: tick => first_ticks.push(tick.price),
            onStatus: (_symbol, status) => first_statuses.push(status),
        };
        const second: TLiveTickHandlers = {
            onTick: tick => second_ticks.push(tick.price),
            onStatus: (_symbol, status) => second_statuses.push(status),
        };

        const cleanup_first = subscribeToLiveTicks(['R_100'], first);
        const cleanup_second = subscribeToLiveTicks(['R_100'], second);
        await flush();

        expect(api.send).toHaveBeenCalledTimes(1);
        expect(api.send).toHaveBeenCalledWith({ ticks: 'R_100', subscribe: 1 });
        expect(first_statuses).toContain('live');
        expect(second_statuses).toContain('live');

        emit({ msg_type: 'tick', tick: { symbol: 'R_100', quote: 123.45, epoch: 1700 } });
        expect(first_ticks).toEqual([123.45]);
        expect(second_ticks).toEqual([123.45]);

        cleanup_first();
        expect(api.forget).not.toHaveBeenCalled();
        cleanup_second();
        expect(api.forget).toHaveBeenCalledWith('sub-1');
    });

    it('shows LIVE from a real tick even when the subscribe acknowledgement is late', async () => {
        jest.useFakeTimers();
        const { api, emit } = createApi();
        api.send.mockReturnValue(new Promise(() => undefined));
        mock_api_base.api = api;

        const statuses: string[] = [];
        const cleanup = subscribeToLiveTicks(['R_100'], {
            onTick: jest.fn(),
            onStatus: (_symbol, status) => statuses.push(status),
        });

        emit({ msg_type: 'tick', tick: { symbol: 'R_100', quote: 10.5, epoch: 1700, id: 'sub-late' } });
        expect(statuses[statuses.length - 1]).toBe('live');

        // The health timer must not flip a feed that is receiving ticks back to RECONNECTING.
        jest.advanceTimersByTime(5000);
        expect(statuses[statuses.length - 1]).toBe('live');
        expect(api.send).toHaveBeenCalledTimes(1);
        cleanup();
    });

    it('retries a failed subscription and recovers automatically', async () => {
        jest.useFakeTimers();
        const { api } = createApi();
        api.send
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValueOnce({ subscription: { id: 'sub-2' } });
        mock_api_base.api = api;

        const errors: string[] = [];
        const statuses: string[] = [];
        const cleanup = subscribeToLiveTicks(['1HZ10V'], {
            onTick: jest.fn(),
            onError: (_symbol, message) => errors.push(message),
            onStatus: (_symbol, status) => statuses.push(status),
        });
        await flush();

        expect(api.send).toHaveBeenCalledTimes(1);
        expect(errors).toEqual(['network down']);
        expect(statuses).toContain('reconnecting');

        await jest.advanceTimersByTimeAsync(1600);
        await flush();

        expect(api.send).toHaveBeenCalledTimes(2);
        expect(statuses[statuses.length - 1]).toBe('live');

        cleanup();
        expect(api.forget).toHaveBeenCalledWith('sub-2');
    });

    it('keeps retrying when Deriv sends an error response', async () => {
        jest.useFakeTimers();
        const { api } = createApi();
        api.send
            .mockResolvedValueOnce({ error: { message: 'Temporary limit reached' } })
            .mockResolvedValueOnce({ subscription: { id: 'sub-3' } });
        mock_api_base.api = api;

        const errors: string[] = [];
        const cleanup = subscribeToLiveTicks(['R_50'], {
            onTick: jest.fn(),
            onError: (_symbol, message) => errors.push(message),
        });
        await flush();

        expect(errors).toEqual(['Temporary limit reached']);
        await jest.advanceTimersByTimeAsync(1600);
        await flush();
        expect(api.send).toHaveBeenCalledTimes(2);

        cleanup();
        expect(api.forget).toHaveBeenCalledWith('sub-3');
    });

    it('reacts to a socket close event at once, re-subscribes and counts the reconnect', async () => {
        jest.useFakeTimers();
        const { api, emitConnection } = createApi();
        api.send
            .mockResolvedValueOnce({ subscription: { id: 'sub-a' } })
            .mockResolvedValueOnce({ subscription: { id: 'sub-b' } });
        mock_api_base.api = api;

        const statuses: string[] = [];
        const cleanup = subscribeToLiveTicks(['R_25'], {
            onTick: jest.fn(),
            onStatus: (_symbol, status) => statuses.push(status),
        });
        await flush();
        expect(statuses).toContain('live');
        expect(api.send).toHaveBeenCalledTimes(1);

        emitConnection('close');
        expect(statuses[statuses.length - 1]).toBe('reconnecting');

        await jest.advanceTimersByTimeAsync(400);
        await flush();

        expect(api.send).toHaveBeenCalledTimes(2);
        expect(statuses[statuses.length - 1]).toBe('live');
        expect(getExecutionStatsSnapshotForTests().reconnects).toBe(1);
        cleanup();
        endExecutionSession();
    });

    it('switches markets repeatedly without duplicate subscriptions or old-market ticks', async () => {
        const { api, emit } = createApi();
        api.send.mockImplementation((request: { ticks: string }) =>
            Promise.resolve({ subscription: { id: `sub-${request.ticks}` } })
        );
        api.forget.mockResolvedValue({ forget: 1 });
        mock_api_base.api = api;

        const r100: number[] = [];
        const jd10: number[] = [];
        const hz100: number[] = [];

        let off = subscribeToLiveTicks(['R_100'], { onTick: tick => r100.push(tick.price) });
        await flush();
        off();
        expect(api.forget).toHaveBeenLastCalledWith('sub-R_100');

        off = subscribeToLiveTicks(['JD10'], { onTick: tick => jd10.push(tick.price) });
        await flush();
        emit({ msg_type: 'tick', tick: { symbol: 'R_100', quote: 1.5, epoch: 1700 } });
        emit({ msg_type: 'tick', tick: { symbol: 'JD10', quote: 86229.72, epoch: 1701, id: 'sub-JD10' } });
        off();
        expect(api.forget).toHaveBeenLastCalledWith('sub-JD10');

        off = subscribeToLiveTicks(['1HZ100V'], { onTick: tick => hz100.push(tick.price) });
        await flush();
        emit({ msg_type: 'tick', tick: { symbol: 'JD10', quote: 1, epoch: 1702 } });
        emit({ msg_type: 'tick', tick: { symbol: '1HZ100V', quote: 2318.44, epoch: 1703, id: 'sub-1HZ100V' } });

        // One subscribe request per selected market, in order, never more.
        expect(api.send.mock.calls.map(call => (call[0] as { ticks: string }).ticks)).toEqual([
            'R_100',
            'JD10',
            '1HZ100V',
        ]);
        expect(api.forget.mock.calls.map(call => call[0])).toEqual(['sub-R_100', 'sub-JD10']);
        // Ticks only reach the market that is currently selected.
        expect(r100).toEqual([]);
        expect(jd10).toEqual([86229.72]);
        expect(hz100).toEqual([2318.44]);

        off();
        expect(api.forget).toHaveBeenLastCalledWith('sub-1HZ100V');
    });

    it('recovers after a socket drop with one new subscription and one copy of each tick', async () => {
        jest.useFakeTimers();
        const { api, emit, emitConnection } = createApi();
        api.send
            .mockResolvedValueOnce({ subscription: { id: 'sub-1' } })
            .mockResolvedValueOnce({ subscription: { id: 'sub-2' } });
        api.forget.mockResolvedValue({ forget: 1 });
        mock_api_base.api = api;

        const received: number[] = [];
        const statuses: string[] = [];
        const cleanup = subscribeToLiveTicks(['JD10'], {
            onTick: tick => received.push(tick.time),
            onStatus: (_symbol, status) => statuses.push(status),
        });
        await flush();
        expect(api.send).toHaveBeenCalledTimes(1);

        emit({ msg_type: 'tick', tick: { symbol: 'JD10', quote: 86229.72, epoch: 100, id: 'sub-1' } });
        emitConnection('close');
        expect(statuses[statuses.length - 1]).toBe('reconnecting');

        // The same tick arriving again after reconnect is handed to listeners
        // once per message; the series layer drops duplicate epochs.
        await jest.advanceTimersByTimeAsync(400);
        await flush();
        expect(api.send).toHaveBeenCalledTimes(2);
        expect(statuses[statuses.length - 1]).toBe('live');

        emit({ msg_type: 'tick', tick: { symbol: 'JD10', quote: 86229.80, epoch: 101, id: 'sub-2' } });
        expect(received).toEqual([100, 101]);

        // The health timer does not re-subscribe a live feed.
        await jest.advanceTimersByTimeAsync(9000);
        expect(api.send).toHaveBeenCalledTimes(2);

        cleanup();
        expect(api.forget).toHaveBeenCalledWith('sub-2');
        endExecutionSession();
    });
});
