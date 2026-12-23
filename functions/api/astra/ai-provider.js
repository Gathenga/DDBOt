/**
 * Replaceable AI provider adapter for ASTRA.
 *
 * Providers:
 *  - openai      Official OpenAI Responses API, model gpt-6.3-astra (default).
 *  - openrouter  OpenRouter OpenAI-compatible Chat Completions API. Free model
 *                ids end with ":free" (or use the "openrouter/free" router).
 *  - gemini      Google Gemini API (AI Studio) OpenAI-compatible endpoint.
 *
 * Rules:
 *  - Keys live only on the server. They are never returned to the browser.
 *  - The adapter never hides which provider and which model answered. Every
 *    result carries `provider` and the `returned_model` from the API reply.
 *  - A model name is never changed silently. If the user selects OpenAI and
 *    the key is missing or out of credits, that error is returned as-is.
 *
 * AIFreeForever (aifreeforever.com) was checked: it offers free browser chat
 * only. It publishes no API, no developer endpoint and no authorized API
 * integration. ASTRA does not scrape it or automate its website.
 */
import {
    OpenAIError,
    checkOpenAIModel,
    createResponse,
    extractFunctionCalls,
    extractOutputText,
    getAstraModel,
    modelDisplayName,
} from './openai.js';

export const OPENROUTER_API_BASE = 'https://openrouter.ai/api/v1';
export const GEMINI_OPENAI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
export const OPENROUTER_FREE_ROUTER = 'openrouter/free';

const displayNameFor = (provider, model_id) => {
    if (provider === 'openai') return modelDisplayName(model_id);
    if (provider === 'openrouter') return `OpenRouter · ${model_id}`;
    if (provider === 'gemini') return `Google Gemini · ${model_id}`;
    return model_id;
};

/** Configured provider id: openai (default), openrouter or gemini. */
export const getAiProvider = env => {
    const raw = String(env?.ASTRA_AI_PROVIDER || 'openai').trim().toLowerCase();
    if (raw === 'openrouter' || raw === 'openai-compatible') return 'openrouter';
    if (raw === 'gemini' || raw === 'google') return 'gemini';
    return 'openai';
};

const compatibleConfig = env => {
    const provider = getAiProvider(env);
    if (provider === 'openrouter') {
        const model = String(env?.OPENROUTER_MODEL || OPENROUTER_FREE_ROUTER).trim() || OPENROUTER_FREE_ROUTER;
        return {
            provider,
            label: 'OpenRouter',
            api: 'Chat Completions API',
            base: OPENROUTER_API_BASE,
            key: String(env?.OPENROUTER_API_KEY || '').trim(),
            key_name: 'OPENROUTER_API_KEY',
            model,
            headers: {
                'HTTP-Referer': 'https://ddbot.pages.dev',
                'X-Title': 'Khabib FX ASTRA',
            },
        };
    }
    if (provider === 'gemini') {
        const model = String(env?.GEMINI_MODEL || 'gemini-3.5-flash-lite').trim() || 'gemini-3.5-flash-lite';
        return {
            provider,
            label: 'Google Gemini (AI Studio)',
            api: 'OpenAI-compatible Chat Completions API',
            base: GEMINI_OPENAI_BASE,
            key: String(env?.GEMINI_API_KEY || '').trim(),
            key_name: 'GEMINI_API_KEY',
            model,
            headers: {},
        };
    }
    return null;
};

/** Public description of the active provider. Contains no secrets. */
export const getProviderInfo = env => {
    const cfg = compatibleConfig(env);
    if (cfg) {
        return {
            provider_id: cfg.provider,
            provider: cfg.label,
            api: cfg.api,
            model: cfg.model,
            model_name: displayNameFor(cfg.provider, cfg.model),
            key_name: cfg.key_name,
            has_key: Boolean(cfg.key),
        };
    }
    const model = getAstraModel(env);
    return {
        provider_id: 'openai',
        provider: 'OpenAI',
        api: 'Responses API',
        model,
        model_name: modelDisplayName(model),
        key_name: 'OPENAI_API_KEY',
        has_key: Boolean(String(env?.OPENAI_API_KEY || '').trim()),
    };
};

export const hasAiProviderKey = env => getProviderInfo(env).has_key;

const timeoutSignal = ms =>
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;

const readErrorBody = async response => {
    let body = {};
    try {
        body = await response.json();
    } catch {
        body = {};
    }
    const error = body?.error && typeof body.error === 'object' ? body.error : {};
    return {
        message: String(error.message || body?.message || `AI provider request failed (HTTP ${response.status}).`),
        code: String(error.code || ''),
        type: String(error.type || ''),
    };
};

/**
 * Real connectivity check for the active provider. Returns CONNECTED only
 * after the provider accepted the request with the configured key.
 */
export const checkAiProvider = async (env, { fetchImpl = fetch } = {}) => {
    const provider = getAiProvider(env);
    if (provider === 'openai') {
        const result = await checkOpenAIModel(env, { fetchImpl });
        return { ...result, provider: 'OpenAI', provider_id: 'openai', api: 'Responses API' };
    }
    const cfg = compatibleConfig(env);
    const base = {
        provider: cfg.label,
        provider_id: cfg.provider,
        api: cfg.api,
        configured_model_id: cfg.model,
        model_name: displayNameFor(cfg.provider, cfg.model),
        returned_model_id: null,
    };
    if (!cfg.key) {
        return {
            ...base,
            status: 'AUTHENTICATION_REQUIRED',
            http_status: null,
            error: `${cfg.key_name} is not set on the server. Add it as a secret in the deployment settings, then reload.`,
        };
    }
    try {
        if (cfg.provider === 'openrouter') {
            const key_response = await fetchImpl(`${cfg.base}/key`, {
                method: 'GET',
                headers: { Authorization: `Bearer ${cfg.key}`, Accept: 'application/json', ...cfg.headers },
                signal: timeoutSignal(15000),
            });
            if (!key_response.ok) {
                const details = await readErrorBody(key_response);
                return {
                    ...base,
                    status: key_response.status === 401 || key_response.status === 403 ? 'AUTHENTICATION_REQUIRED' : 'ERROR',
                    http_status: key_response.status,
                    error: details.message,
                    error_code: details.code || null,
                };
            }
        }
        const models_response = await fetchImpl(`${cfg.base}/models`, {
            method: 'GET',
            headers: { Authorization: `Bearer ${cfg.key}`, Accept: 'application/json', ...cfg.headers },
            signal: timeoutSignal(15000),
        });
        if (!models_response.ok) {
            const details = await readErrorBody(models_response);
            return {
                ...base,
                status: models_response.status === 401 || models_response.status === 403 ? 'AUTHENTICATION_REQUIRED' : 'ERROR',
                http_status: models_response.status,
                error: details.message,
                error_code: details.code || null,
            };
        }
        let body = {};
        try {
            body = await models_response.json();
        } catch {
            return { ...base, status: 'ERROR', http_status: models_response.status, error: `${cfg.label} returned an unreadable model list.` };
        }
        const list = Array.isArray(body?.data) ? body.data : [];
        const ids = list.map(item => String(item?.id || '')).filter(Boolean);
        if (cfg.provider === 'openrouter' && cfg.model === OPENROUTER_FREE_ROUTER) {
            return {
                ...base,
                returned_model_id: cfg.model,
                status: 'CONNECTED',
                http_status: models_response.status,
                error: null,
                note: 'OpenRouter routes this alias to an available free model. The actual model id is reported on every reply.',
            };
        }
        if (ids.length && !ids.includes(cfg.model)) {
            return {
                ...base,
                status: 'MODEL_UNAVAILABLE',
                http_status: models_response.status,
                error: `${cfg.label} did not list the configured model "${cfg.model}". Choose another model id or add it to the provider account.`,
            };
        }
        return {
            ...base,
            returned_model_id: cfg.model,
            status: 'CONNECTED',
            http_status: models_response.status,
            error: null,
        };
    } catch (error) {
        return { ...base, status: 'ERROR', http_status: null, error: error instanceof Error ? error.message : `${cfg.label} could not be reached.` };
    }
};

/**
 * Full tool-calling chat loop for OpenAI-compatible Chat Completions providers
 * (OpenRouter, Google Gemini AI Studio). Returns the same fields that
 * handleChat uses for the OpenAI Responses path.
 */
export const runCompatibleChat = async (
    env,
    { instructions, history = [], message, tools = [], max_rounds = 6, execute_tool },
    { fetchImpl = fetch } = {}
) => {
    const cfg = compatibleConfig(env);
    if (!cfg) throw new OpenAIError('No OpenAI-compatible AI provider is configured.', { code: 'AUTHENTICATION_REQUIRED', status: 503 });
    if (!cfg.key) {
        throw new OpenAIError(`${cfg.key_name} is not set on the server. ASTRA cannot call ${cfg.label} until the key is added.`, {
            code: 'AUTHENTICATION_REQUIRED',
            status: 503,
        });
    }

    const messages = [{ role: 'system', content: instructions }];
    history.forEach(item => {
        if (!item?.content) return;
        messages.push({ role: item.role === 'assistant' ? 'assistant' : 'user', content: String(item.content) });
    });
    messages.push({ role: 'user', content: message });

    const tool_defs = tools
        .filter(item => item?.name)
        .map(item => ({
            type: 'function',
            function: { name: item.name, description: item.description || '', parameters: item.parameters || { type: 'object', properties: {} } },
        }));

    const tool_trace = [];
    const models = [];
    let total_input = 0;
    let total_output = 0;
    let total_cached = 0;
    let total_cost = 0;
    let final_text = '';
    let response_id = null;
    let finish_reason = null;

    for (let round = 0; round < max_rounds; round += 1) {
        const body = { model: cfg.model, messages, max_tokens: 6000 };
        if (tool_defs.length) {
            body.tools = tool_defs;
            body.tool_choice = 'auto';
        }
        let response;
        try {
            response = await fetchImpl(`${cfg.base}/chat/completions`, {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${cfg.key}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                    ...cfg.headers,
                },
                body: JSON.stringify(body),
                signal: timeoutSignal(90000),
            });
        } catch (error) {
            throw new OpenAIError(`${cfg.label} could not be reached: ${error instanceof Error ? error.message : 'network error'}.`, {
                code: 'AI_UNREACHABLE',
            });
        }
        if (!response.ok) {
            const details = await readErrorBody(response);
            const code =
                response.status === 401 || response.status === 403
                    ? 'AUTHENTICATION_REQUIRED'
                    : response.status === 404
                      ? 'MODEL_UNAVAILABLE'
                      : details.code || 'AI_REQUEST_FAILED';
            throw new OpenAIError(details.message, { status: response.status, code, type: details.type });
        }
        let data = {};
        try {
            data = await response.json();
        } catch {
            throw new OpenAIError(`${cfg.label} returned an unreadable response.`, { code: 'AI_BAD_RESPONSE' });
        }
        const returned_model = String(data?.model || '').trim();
        if (!returned_model) throw new OpenAIError(`${cfg.label} did not return a model identifier.`, { code: 'AI_BAD_RESPONSE' });
        if (!models.includes(returned_model)) models.push(returned_model);

        const usage = data?.usage && typeof data.usage === 'object' ? data.usage : {};
        const in_tokens = Number(usage.prompt_tokens ?? usage.input_tokens) || 0;
        const out_tokens = Number(usage.completion_tokens ?? usage.output_tokens) || 0;
        const cached = Number(usage.prompt_tokens_details?.cached_tokens) || 0;
        total_input += in_tokens;
        total_output += out_tokens;
        total_cached += cached;
        // OpenRouter reports the real charge in usage.cost. Free models report 0.
        if (Number.isFinite(Number(usage.cost))) total_cost += Number(usage.cost);
        response_id = data?.id || response_id;

        const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
        finish_reason = choice?.finish_reason || finish_reason;
        const assistant = choice?.message || {};
        const raw_text =
            typeof assistant.content === 'string'
                ? assistant.content
                : Array.isArray(assistant.content)
                  ? assistant.content.map(part => (typeof part === 'string' ? part : String(part?.text || ''))).join('')
                  : '';
        const text = raw_text.trim();
        const raw_calls = Array.isArray(assistant.tool_calls) ? assistant.tool_calls : [];
        const calls = raw_calls
            .filter(item => item?.function?.name)
            .map(item => ({
                id: String(item.id || `call_${round}_${Math.random().toString(36).slice(2, 8)}`),
                name: String(item.function.name),
                arguments: String(item.function.arguments || '{}'),
            }));

        if (!calls.length) {
            final_text = text;
            break;
        }

        messages.push({ role: 'assistant', content: text || null, tool_calls: raw_calls });
        for (const call of calls) {
            let parsed_args = {};
            try {
                parsed_args = JSON.parse(call.arguments || '{}');
            } catch {
                parsed_args = {};
            }
            let result;
            try {
                result = await execute_tool(call.name, call.arguments || '{}');
            } catch (error) {
                result = { ok: false, error: error instanceof Error ? error.message : 'Tool failed.' };
            }
            tool_trace.push({
                name: call.name,
                arguments: parsed_args,
                ok: Boolean(result?.ok),
                result_summary: result?.ok ? result : { ok: false, error: result?.error || 'Tool failed.' },
            });
            messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(result) });
        }
        final_text = text || 'Astra used its tools and completed the analysis.';
    }

    if (!final_text) final_text = 'Astra reached the tool-call limit for this message. Ask a narrower follow-up question.';

    return {
        provider: cfg.provider,
        provider_label: cfg.label,
        api: cfg.api,
        requested_model: cfg.model,
        returned_model: models[models.length - 1] || cfg.model,
        returned_models: models,
        response_id,
        finish_reason,
        usage: { input_tokens: total_input, output_tokens: total_output, cached_tokens: total_cached },
        cost_usd: Math.round((total_cost + Number.EPSILON) * 1_000_000) / 1_000_000,
        text: final_text,
        tool_trace,
    };
};

/** Imported so callers that only need the Responses loop can reuse it. */
export { createResponse, extractFunctionCalls, extractOutputText };
