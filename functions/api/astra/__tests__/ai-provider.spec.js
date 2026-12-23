import {
    checkAiProvider,
    getAiProvider,
    getProviderInfo,
    hasAiProviderKey,
    runCompatibleChat,
} from '../ai-provider.js';

const jsonResponse = (body, { status = 200 } = {}) => ({
    ok: status >= 200 && status < 300,
    status,
    headers: { get: () => null },
    json: async () => body,
});

describe('ASTRA replaceable AI provider adapter', () => {
    it('defaults to OpenAI and keeps gpt-6.3-astra as the configured model', () => {
        expect(getAiProvider({})).toBe('openai');
        const info = getProviderInfo({ OPENAI_MODEL: 'gpt-6.3-astra' });
        expect(info).toMatchObject({
            provider_id: 'openai',
            provider: 'OpenAI',
            api: 'Responses API',
            model: 'gpt-6.3-astra',
            key_name: 'OPENAI_API_KEY',
            has_key: false,
        });
    });

    it('selects OpenRouter without asking for an OpenAI key', () => {
        const env = { ASTRA_AI_PROVIDER: 'openrouter', OPENROUTER_MODEL: 'openrouter/free' };
        expect(getAiProvider(env)).toBe('openrouter');
        expect(hasAiProviderKey(env)).toBe(false);
        expect(getProviderInfo({ ...env, OPENROUTER_API_KEY: 'sk-or-test' })).toMatchObject({
            provider_id: 'openrouter',
            provider: 'OpenRouter',
            api: 'Chat Completions API',
            model: 'openrouter/free',
            key_name: 'OPENROUTER_API_KEY',
            has_key: true,
        });
    });

    it('reports AUTHENTICATION_REQUIRED when the OpenRouter key is missing', async () => {
        const fetchImpl = jest.fn();
        const result = await checkAiProvider({ ASTRA_AI_PROVIDER: 'openrouter' }, { fetchImpl });
        expect(result.status).toBe('AUTHENTICATION_REQUIRED');
        expect(result.error).toMatch(/OPENROUTER_API_KEY/);
        expect(fetchImpl).not.toHaveBeenCalled();
    });

    it('verifies an OpenRouter key and configured free model with real requests', async () => {
        const fetchImpl = jest.fn(async url => {
            if (url.endsWith('/key')) return jsonResponse({ data: { label: 'test', usage: 0 } });
            if (url.endsWith('/models')) return jsonResponse({ data: [{ id: 'google/gemma-4-31b-it:free' }, { id: 'nvidia/nemotron-3.5-super-vl:free' }] });
            throw new Error(`Unexpected URL ${url}`);
        });
        const result = await checkAiProvider(
            { ASTRA_AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_MODEL: 'google/gemma-4-31b-it:free' },
            { fetchImpl }
        );
        expect(result.status).toBe('CONNECTED');
        expect(result.provider_id).toBe('openrouter');
        expect(result.returned_model_id).toBe('google/gemma-4-31b-it:free');
        expect(fetchImpl).toHaveBeenCalledTimes(2);

        const missing = await checkAiProvider(
            { ASTRA_AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_MODEL: 'not/a-model:free' },
            { fetchImpl }
        );
        expect(missing.status).toBe('MODEL_UNAVAILABLE');
    });

    it('runs a tool-calling chat loop and reports the real model that answered', async () => {
        const calls = [];
        const fetchImpl = jest.fn(async (url, init) => {
            calls.push({ url, body: JSON.parse(init.body) });
            if (calls.length === 1) {
                return jsonResponse({
                    id: 'gen-1',
                    model: 'nvidia/nemotron-3.5-super-vl:free',
                    choices: [
                        {
                            finish_reason: 'tool_calls',
                            message: {
                                role: 'assistant',
                                content: null,
                                tool_calls: [
                                    {
                                        id: 'call_1',
                                        type: 'function',
                                        function: { name: 'get_deriv_symbols', arguments: '{"query":"volatility"}' },
                                    },
                                ],
                            },
                        },
                    ],
                    usage: { prompt_tokens: 100, completion_tokens: 20 },
                });
            }
            return jsonResponse({
                id: 'gen-2',
                model: 'nvidia/nemotron-3.5-super-vl:free',
                choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'R_100 is available.' } }],
                usage: { prompt_tokens: 150, completion_tokens: 10, cost: 0 },
            });
        });
        const execute_tool = jest.fn(async () => ({ ok: true, symbols: [{ symbol: 'R_100' }] }));
        const result = await runCompatibleChat(
            { ASTRA_AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-test', OPENROUTER_MODEL: 'nvidia/nemotron-3.5-super-vl:free' },
            {
                instructions: 'You are ASTRA.',
                history: [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }],
                message: 'List volatility symbols.',
                tools: [{ type: 'function', name: 'get_deriv_symbols', description: 'List symbols', parameters: { type: 'object', properties: {} } }],
                max_rounds: 4,
                execute_tool,
            },
            { fetchImpl }
        );

        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(calls[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
        expect(calls[0].body.messages[0]).toEqual({ role: 'system', content: 'You are ASTRA.' });
        expect(calls[0].body.messages).toHaveLength(4);
        expect(calls[0].body.tools[0].function.name).toBe('get_deriv_symbols');
        expect(execute_tool).toHaveBeenCalledWith('get_deriv_symbols', '{"query":"volatility"}');
        expect(calls[1].body.messages.some(item => item.role === 'tool' && item.tool_call_id === 'call_1')).toBe(true);
        expect(result.text).toBe('R_100 is available.');
        expect(result.returned_model).toBe('nvidia/nemotron-3.5-super-vl:free');
        expect(result.provider).toBe('openrouter');
        expect(result.tool_trace).toEqual([
            { name: 'get_deriv_symbols', arguments: { query: 'volatility' }, ok: true, result_summary: { ok: true, symbols: [{ symbol: 'R_100' }] } },
        ]);
        expect(result.usage).toEqual({ input_tokens: 250, output_tokens: 30, cached_tokens: 0 });
    });

    it('never invents a reply when the provider returns an error', async () => {
        const fetchImpl = jest.fn(async () =>
            jsonResponse({ error: { message: 'Rate limit exceeded', code: 'rate_limit_exceeded' } }, { status: 429 })
        );
        await expect(
            runCompatibleChat(
                { ASTRA_AI_PROVIDER: 'openrouter', OPENROUTER_API_KEY: 'sk-or-test' },
                { instructions: 'x', message: 'hi', tools: [], execute_tool: jest.fn() },
                { fetchImpl }
            )
        ).rejects.toMatchObject({ status: 429, code: 'rate_limit_exceeded', message: 'Rate limit exceeded' });
    });
});
