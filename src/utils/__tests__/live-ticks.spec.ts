import { api_base } from '@/external/bot-skeleton';
import { subscribeToLiveTicks, type TLiveTickHandlers } from '../live-ticks';

jest.mock('@/external/bot-skeleton', () => ({
    api_base: { api: null },
}));

const mock_api_base = api_base as unknown as { api: unknown };

type TListener = (message: unknown) => void;

const createApi = () => {
    const listeners = new Set<TListener>();
    const api = {
        send: jest.fn(),
        forget: jest.fn(() => Promise.resolve({ forget: 1 })),
        onMessage: () => ({
            subscribe: (callback: TListener) => {
                listeners.add(callback);
                return { unsubscribe: () => listeners.delete(callback) };
            },
        }),
        connection: { readyState: 1 },
    };
    const emit = (message: unknown) => listeners.forEach(listener => listener({ data: message }));
    return { api, emit, listeners };
};

const flush = async () => {
    await Promise.resolve();
    await Promise.resolve();
};

describe('live tick subscription manager', () => {
    beforeEach(() => {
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
});
