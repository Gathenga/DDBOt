import {
    buildOAuthAccountList,
    buildOAuthAllAccountsBalance,
    buildOAuthAuthData,
    buildOAuthClientAccounts,
    buildOtpUrl,
    createOptionsSocket,
    DerivSessionExpiredError,
    DERIV_OPTIONS_WS_PUBLIC,
    normaliseOptionsRequest,
    normaliseOptionsResponse,
    requestOtpUrl,
} from '../deriv-options';
import type { TDerivOAuthSession } from '../deriv-oauth';

const session: TDerivOAuthSession = {
    access_token: 'test-token-not-real',
    expires_at: Date.now() + 60000,
    active_account_id: 'VRTC1234',
    accounts: [
        { account_id: 'VRTC1234', balance: 10000, currency: 'USD', group: 'row', status: 'active', account_type: 'demo' },
        { account_id: 'CR5678', balance: 25.5, currency: 'EUR', group: 'row', status: 'active', account_type: 'real' },
    ],
};

const jsonResponse = (body: unknown, status = 200) =>
    ({
        ok: status >= 200 && status < 300,
        status,
        json: async () => body,
    }) as Response;

describe('normaliseOptionsRequest', () => {
    it('moves symbol to underlying_symbol for proposal requests', () => {
        const result = normaliseOptionsRequest({
            proposal: 1,
            symbol: 'R_100',
            contract_type: 'CALL',
            amount: 10,
            currency: 'USD',
            duration: 5,
            duration_unit: 't',
        }) as Record<string, unknown>;
        expect(result.underlying_symbol).toBe('R_100');
        expect('symbol' in result).toBe(false);
    });

    it('keeps an existing underlying_symbol and removes symbol', () => {
        const result = normaliseOptionsRequest({ proposal: 1, symbol: 'R_50', underlying_symbol: 'R_100' }) as Record<
            string,
            unknown
        >;
        expect(result.underlying_symbol).toBe('R_100');
        expect('symbol' in result).toBe(false);
    });

    it('leaves ticks, ticks_history and contracts_for untouched', () => {
        expect(normaliseOptionsRequest({ ticks: 'R_100', subscribe: 1 })).toEqual({ ticks: 'R_100', subscribe: 1 });
        expect(normaliseOptionsRequest({ contracts_for: 'R_100' })).toEqual({ contracts_for: 'R_100' });
        expect(normaliseOptionsRequest({ ticks_history: 'R_100', count: 5 })).toEqual({
            ticks_history: 'R_100',
            count: 5,
        });
    });

    it('moves symbol inside buy parameters', () => {
        const result = normaliseOptionsRequest({
            buy: '1',
            price: 10,
            parameters: { symbol: 'R_100', contract_type: 'CALL', amount: 10 },
        }) as { parameters: Record<string, unknown> };
        expect(result.parameters.underlying_symbol).toBe('R_100');
        expect('symbol' in result.parameters).toBe(false);
    });

    it('removes the all-accounts flag from balance requests', () => {
        const result = normaliseOptionsRequest({ balance: 1, subscribe: 1, account: 'all' });
        expect(result).toEqual({ balance: 1, subscribe: 1 });
    });

    it('does not change unrelated requests', () => {
        const original = { ping: 1, req_id: 7 };
        expect(normaliseOptionsRequest(original)).toEqual(original);
    });
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const response = (input: unknown): Record<string, any> => normaliseOptionsResponse(input) as Record<string, any>;

describe('normaliseOptionsResponse', () => {
    it('maps active symbol fields to the old field names', () => {
        const result = response({
            msg_type: 'active_symbols',
            active_symbols: [
                {
                    underlying_symbol: 'R_100',
                    underlying_symbol_name: 'Volatility 100 Index',
                    pip_size: 0.01,
                    market: 'synthetic_index',
                    submarket: 'random_index',
                    subgroup: 'synthetics',
                    exchange_is_open: 1,
                },
            ],
        });
        expect(result.active_symbols[0]).toMatchObject({
            symbol: 'R_100',
            display_name: 'Volatility 100 Index',
            pip: 0.01,
            exchange_is_open: 1,
            market_display_name: 'Synthetic Indices',
            submarket_display_name: 'Continuous Indices',
            subgroup_display_name: 'Synthetics',
        });
    });

    it('removes a duplicated symbol suffix and normalises suspended flags', () => {
        const result = response({
            msg_type: 'active_symbols',
            active_symbols: [
                {
                    underlying_symbol: 'WLDAUD',
                    underlying_symbol_name: 'AUD BasketWLDAUD',
                    pip_size: 0.001,
                    market: 'synthetic_index',
                    exchange_is_open: 1,
                    is_trading_suspended: 1,
                },
            ],
        });
        expect(result.active_symbols[0]).toMatchObject({
            symbol: 'WLDAUD',
            display_name: 'AUD Basket',
            is_trading_suspended: 1,
            exchange_is_open: 1,
        });
    });

    it('adds contract type and symbol to a proposal from echo_req', () => {
        const result = response({
            msg_type: 'proposal',
            echo_req: {
                contract_type: 'DIGITOVER',
                underlying_symbol: 'R_100',
                passthrough: { purchase_reference: 'ref-1' },
            },
            proposal: { id: 'p-1', ask_price: 10, payout: 19.2 },
        });
        expect(result.proposal).toMatchObject({
            contract_type: 'DIGITOVER',
            symbol: 'R_100',
            passthrough: { purchase_reference: 'ref-1' },
        });
        expect(result.passthrough).toEqual({ purchase_reference: 'ref-1' });
    });

    it('maps open contract fields and boolean flags', () => {
        const result = response({
            msg_type: 'proposal_open_contract',
            proposal_open_contract: {
                contract_id: 123,
                underlying_symbol: 'R_100',
                account_id: 'VRTC1234',
                entry_spot: '100.5',
                exit_spot: '101.5',
                is_sold: 1,
                is_expired: 0,
                is_valid_to_sell: 1,
            },
        });
        expect(result.proposal_open_contract).toMatchObject({
            symbol: 'R_100',
            loginid: 'VRTC1234',
            entry_tick: '100.5',
            exit_tick: '101.5',
            is_sold: true,
            is_expired: false,
            is_valid_to_sell: true,
        });
    });

    it('maps transaction and history fields', () => {
        const transaction = response({
            msg_type: 'transaction',
            transaction: { action: 'buy', underlying_symbol: 'R_100', contract_id: 5 },
        });
        expect(transaction.transaction.symbol).toBe('R_100');
        const history = response({
            msg_type: 'history',
            pip_size: 2,
            history: { prices: [1, 2], times: [10, 11] },
        });
        expect(history.pip).toBe(2);
    });

    it('adds the legacy barrier_category and start_type to contracts_for items', () => {
        const result = response({
            msg_type: 'contracts_for',
            contracts_for: {
                available: [
                    { contract_category: 'callput', contract_type: 'CALL', underlying_symbol: 'R_100' },
                    { contract_category: 'digits', contract_type: 'DIGITOVER' },
                    { contract_category: 'touchnotouch', contract_type: 'ONETOUCH' },
                    { contract_category: 'higherlower', contract_type: 'HIGHER' },
                ],
            },
        });
        const available = result.contracts_for.available;
        expect(available[0]).toMatchObject({ symbol: 'R_100', barrier_category: 'euro_atm', start_type: 'spot' });
        expect(available[1].barrier_category).toBe('non_financial');
        expect(available[2].barrier_category).toBe('american');
        expect(available[3].barrier_category).toBe('euro_non_atm');
    });

    it('adds the legacy symbol field to trading_times symbols', () => {
        const result = response({
            msg_type: 'trading_times',
            trading_times: {
                markets: [
                    {
                        name: 'Forex',
                        submarkets: [
                            {
                                name: 'Major Pairs',
                                symbols: [{ underlying_symbol: 'frxAUDUSD', name: 'AUD/USD' }],
                            },
                        ],
                    },
                ],
            },
        });
        expect(result.trading_times.markets[0].submarkets[0].symbols[0]).toMatchObject({
            underlying_symbol: 'frxAUDUSD',
            symbol: 'frxAUDUSD',
            events: [],
            trading_days: [],
        });
    });

    it('adds the legacy symbol field to portfolio contracts', () => {
        const result = response({
            msg_type: 'portfolio',
            portfolio: {
                contracts: [
                    {
                        contract_id: 24834583019,
                        contract_type: 'DIGITOVER',
                        underlying_symbol: 'JD10',
                        buy_price: 1,
                        purchase_time: 1798016961,
                    },
                ],
            },
        });
        expect(result.portfolio.contracts[0]).toMatchObject({
            contract_id: 24834583019,
            underlying_symbol: 'JD10',
            symbol: 'JD10',
            contract_type: 'DIGITOVER',
            buy_price: 1,
        });
        // An entry that already has symbol keeps its own value.
        const both = response({
            msg_type: 'portfolio',
            portfolio: { contracts: [{ contract_id: 1, symbol: 'R_100', underlying_symbol: 'JD10' }] },
        });
        expect(both.portfolio.contracts[0].symbol).toBe('R_100');
    });

    it('keeps error messages unchanged', () => {
        const original = {
            msg_type: 'proposal',
            error: { code: 'MarketIsClosed', message: 'Market is closed' },
            echo_req: { proposal: 1 },
        };
        expect(normaliseOptionsResponse(original)).toEqual(original);
    });
});

describe('createOptionsSocket', () => {
    it('adapts outgoing requests and incoming messages', () => {
        const raw_listeners: Record<string, Array<(event: unknown) => void>> = {
            open: [],
            close: [],
            error: [],
            message: [],
        };
        const sent: string[] = [];
        const raw = {
            readyState: 1,
            addEventListener: (type: string, callback: (event: unknown) => void) => {
                raw_listeners[type].push(callback);
            },
            send: (data: string) => sent.push(data),
            close: () => undefined,
        } as unknown as WebSocket;

        const socket = createOptionsSocket(raw);
        const received: string[] = [];
        socket.onmessage = event => received.push((event as { data: string }).data);

        socket.send(JSON.stringify({ proposal: 1, symbol: 'R_100', contract_type: 'CALL' }));
        expect(JSON.parse(sent[0])).toMatchObject({ underlying_symbol: 'R_100', proposal: 1 });
        expect(JSON.parse(sent[0]).symbol).toBeUndefined();

        raw_listeners.message.forEach(listener =>
            listener({
                data: JSON.stringify({
                    msg_type: 'proposal',
                    echo_req: { contract_type: 'CALL', underlying_symbol: 'R_100' },
                    proposal: { id: 'p-1', ask_price: 10, payout: 19 },
                }),
            })
        );
        expect(JSON.parse(received[0]).proposal.contract_type).toBe('CALL');
    });
});

describe('requestOtpUrl', () => {
    it('asks the OTP endpoint with a Bearer header and returns the WebSocket URL', async () => {
        const calls: Array<{ url: string; init: RequestInit }> = [];
        const fetchImpl = (async (url: string, init: RequestInit) => {
            calls.push({ url, init });
            return jsonResponse({
                data: { url: 'wss://api.derivws.com/trading/v1/options/ws/demo?otp=example' },
            });
        }) as unknown as typeof fetch;

        const url = await requestOtpUrl({
            account_id: 'VRTC1234',
            access_token: 'test-token-not-real',
            fetchImpl,
        });

        expect(url).toBe('wss://api.derivws.com/trading/v1/options/ws/demo?otp=example');
        expect(calls[0].url).toBe(buildOtpUrl('VRTC1234'));
        expect(calls[0].init.method).toBe('POST');
        const headers = calls[0].init.headers as Record<string, string>;
        expect(headers.Authorization).toBe('Bearer test-token-not-real');
        expect(headers['Deriv-App-ID']).toBeUndefined();
    });

    it('reports an expired session on 401 without leaking the token', async () => {
        const fetchImpl = (async () => jsonResponse({}, 401)) as unknown as typeof fetch;
        await expect(
            requestOtpUrl({ account_id: 'VRTC1234', access_token: 'secret-should-not-appear', fetchImpl })
        ).rejects.toBeInstanceOf(DerivSessionExpiredError);
    });

    it('rejects an untrusted WebSocket address', async () => {
        const fetchImpl = (async () =>
            jsonResponse({ data: { url: 'wss://example.com/socket' } })) as unknown as typeof fetch;
        await expect(
            requestOtpUrl({ account_id: 'VRTC1234', access_token: 'test-token', fetchImpl })
        ).rejects.toThrow('unexpected WebSocket address');
    });

    it('reports an HTTP error with the status code', async () => {
        const fetchImpl = (async () => jsonResponse({}, 500)) as unknown as typeof fetch;
        await expect(
            requestOtpUrl({ account_id: 'VRTC1234', access_token: 'test-token', fetchImpl })
        ).rejects.toThrow('HTTP 500');
    });

    it('uses the public socket URL constant for market data', () => {
        expect(DERIV_OPTIONS_WS_PUBLIC).toBe('wss://api.derivws.com/trading/v1/options/ws/public');
    });
});

describe('OAuth account helpers', () => {
    it('maps the REST account list without copying the token', () => {
        const list = buildOAuthAccountList(session);
        expect(list[0]).toMatchObject({ loginid: 'VRTC1234', currency: 'USD', is_virtual: 1, token: '' });
        expect(list[1]).toMatchObject({ loginid: 'CR5678', currency: 'EUR', is_virtual: 0, token: '' });
        expect(JSON.stringify(list)).not.toContain('test-token-not-real');
    });

    it('builds auth data for the active account', () => {
        const auth = buildOAuthAuthData(session);
        expect(auth.loginid).toBe('VRTC1234');
        expect(auth.currency).toBe('USD');
        expect(auth.balance).toBe(10000);
        expect(auth.is_virtual).toBe(1);
        expect(auth.account_list).toHaveLength(2);
    });

    it('builds the all-accounts balance map from real balances', () => {
        const balances = buildOAuthAllAccountsBalance(session);
        expect(balances.balance).toBe(10000);
        expect(balances.currency).toBe('USD');
        expect(balances.accounts.CR5678.balance).toBe(25.5);
        expect(balances.accounts.CR5678.currency).toBe('EUR');
    });

    it('builds clientAccounts for UI currency checks without a token', () => {
        const client_accounts = buildOAuthClientAccounts(session);
        expect(client_accounts.VRTC1234.currency).toBe('USD');
        expect('token' in client_accounts.VRTC1234).toBe(false);
        expect(JSON.stringify(client_accounts)).not.toContain('test-token-not-real');
    });
});
