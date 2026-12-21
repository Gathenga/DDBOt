/**
 * OpenAI Responses API client for ASTRA.
 *
 * The configured model is never substituted. Every call reports the model id
 * returned by the API, and an access problem is returned with the real API
 * error message.
 */

export const OPENAI_API_BASE = 'https://api.openai.com/v1';
export const DEFAULT_ASTRA_MODEL = 'gpt-6.3-astra';
// Public prices per 1M tokens for gpt-6.3-astra (USD).
const PRICES_PER_MILLION = { input: 8, cached_input: 0.4, output: 40 };

export class OpenAIError extends Error {
    constructor(message, { status = 0, code = 'OPENAI_ERROR', type = '', response_id = null } = {}) {
        super(message);
        this.name = 'OpenAIError';
        this.status = status;
        this.code = code;
        this.type = type;
        this.response_id = response_id;
    }
}

export const getAstraModel = env => String(env?.OPENAI_MODEL || DEFAULT_ASTRA_MODEL).trim() || DEFAULT_ASTRA_MODEL;

export const modelDisplayName = model_id => {
    if (model_id === 'gpt-6.3-astra') return 'GPT-6.3 Astra';
    return model_id;
};

const readErrorBody = async response => {
    let body = {};
    try {
        body = await response.json();
    } catch {
        body = {};
    }
    const error = body?.error && typeof body.error === 'object' ? body.error : {};
    return {
        message: String(error.message || body?.message || `OpenAI request failed (HTTP ${response.status}).`),
        code: String(error.code || ''),
        type: String(error.type || ''),
    };
};

const timeoutSignal = ms =>
    typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(ms) : undefined;

const fetchWithRetry = async (url, init, { fetchImpl = fetch, retries = 2 } = {}) => {
    let attempt = 0;
    for (;;) {
        let response;
        try {
            response = await fetchImpl(url, init);
        } catch (error) {
            if (attempt < retries) {
                attempt += 1;
                await new Promise(resolve => setTimeout(resolve, 250 * attempt));
                continue;
            }
            throw new OpenAIError(error?.message || 'OpenAI could not be reached.', { code: 'OPENAI_UNREACHABLE' });
        }
        if ((response.status === 429 || response.status >= 500) && attempt < retries) {
            attempt += 1;
            const retry_after = Number(response.headers?.get?.('retry-after'));
            const delay_ms = Number.isFinite(retry_after) && retry_after > 0 ? Math.min(5000, retry_after * 1000) : 300 * attempt;
            await new Promise(resolve => setTimeout(resolve, delay_ms));
            continue;
        }
        return response;
    }
};

/**
 * Verify that the configured model is really accessible with this API key.
 * Returns CONNECTED only after OpenAI returns the model object.
 */
export const checkOpenAIModel = async (env, { fetchImpl = fetch } = {}) => {
    const api_key = String(env?.OPENAI_API_KEY || '').trim();
    const configured_model = getAstraModel(env);
    const base = {
        provider: 'OpenAI',
        configured_model_id: configured_model,
        model_name: modelDisplayName(configured_model),
        returned_model_id: null,
    };
    if (!api_key) {
        return {
            ...base,
            status: 'AUTHENTICATION_REQUIRED',
            http_status: null,
            error: 'OPENAI_API_KEY is not set on the server. Add it as a secret in the deployment settings, then reload.',
        };
    }
    let response;
    try {
        response = await fetchWithRetry(
            `${OPENAI_API_BASE}/models/${encodeURIComponent(configured_model)}`,
            { method: 'GET', headers: { Authorization: `Bearer ${api_key}`, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) },
            { fetchImpl, retries: 1 }
        );
    } catch (error) {
        return { ...base, status: 'ERROR', http_status: null, error: error instanceof Error ? error.message : 'OpenAI could not be reached.' };
    }
    if (!response.ok) {
        const details = await readErrorBody(response);
        const status = response.status === 401 || response.status === 403
            ? 'AUTHENTICATION_REQUIRED'
            : response.status === 404 || details.code === 'model_not_found'
              ? 'MODEL_UNAVAILABLE'
              : 'ERROR';
        return {
            ...base,
            status,
            http_status: response.status,
            error: details.message,
            error_code: details.code || null,
        };
    }
    let body = {};
    try {
        body = await response.json();
    } catch {
        return { ...base, status: 'ERROR', http_status: response.status, error: 'OpenAI returned an unreadable model response.' };
    }
    const returned_id = String(body?.id || '');
    if (!returned_id) {
        return { ...base, status: 'ERROR', http_status: response.status, error: 'OpenAI did not return a model identifier.' };
    }
    if (returned_id !== configured_model) {
        return {
            ...base,
            returned_model_id: returned_id,
            status: 'MODEL_UNAVAILABLE',
            http_status: response.status,
            error: `OpenAI returned model "${returned_id}" instead of the configured model "${configured_model}". ASTRA does not substitute another model.`,
        };
    }
    return {
        ...base,
        returned_model_id: returned_id,
        model_name: modelDisplayName(returned_id),
        status: 'CONNECTED',
        http_status: response.status,
        error: null,
        owned_by: body?.owned_by || null,
    };
};

export const extractUsage = data => {
    const usage = data?.usage && typeof data.usage === 'object' ? data.usage : {};
    const input_tokens = Number(usage.input_tokens) || 0;
    const output_tokens = Number(usage.output_tokens) || 0;
    const cached_tokens = Number(usage.input_tokens_details?.cached_tokens) || 0;
    return { input_tokens, output_tokens, cached_tokens };
};

/** Estimate cost in USD from reported token usage. */
export const estimateCostUsd = usage => {
    const input = Number(usage?.input_tokens) || 0;
    const output = Number(usage?.output_tokens) || 0;
    const cached = Math.min(input, Number(usage?.cached_tokens) || 0);
    const uncached = Math.max(0, input - cached);
    const cost = (uncached * PRICES_PER_MILLION.input + cached * PRICES_PER_MILLION.cached_input + output * PRICES_PER_MILLION.output) / 1_000_000;
    return Math.round(cost * 1_000_000) / 1_000_000;
};

export const extractOutputText = data => {
    const output = Array.isArray(data?.output) ? data.output : [];
    const texts = [];
    for (const item of output) {
        if (item?.type !== 'message') continue;
        const content = Array.isArray(item.content) ? item.content : [];
        for (const part of content) {
            if (part?.type === 'output_text' && typeof part.text === 'string') texts.push(part.text);
            else if (part?.type === 'refusal' && typeof part.refusal === 'string') texts.push(part.refusal);
        }
    }
    return texts.join('\n').trim();
};

export const extractFunctionCalls = data => {
    const output = Array.isArray(data?.output) ? data.output : [];
    return output
        .filter(item => item?.type === 'function_call')
        .map(item => ({
            name: String(item.name || ''),
            arguments: String(item.arguments || '{}'),
            call_id: String(item.call_id || ''),
        }));
};

/** Send one Responses API request. No model fallback is ever attempted. */
export const createResponse = async (env, body, { fetchImpl = fetch  } = {}) => {
    const api_key = String(env?.OPENAI_API_KEY || '').trim();
    if (!api_key) throw new OpenAIError('OPENAI_API_KEY is not set on the server.', { code: 'AUTHENTICATION_REQUIRED', status: 503 });
    const configured_model = getAstraModel(env);
    const request_body = { ...body, model: configured_model };
    let response;
    try {
        response = await fetchWithRetry(
            `${OPENAI_API_BASE}/responses`,
            {
                method: 'POST',
                headers: { Authorization: `Bearer ${api_key}`, 'Content-Type': 'application/json', Accept: 'application/json' },
                body: JSON.stringify(request_body),
                signal: timeoutSignal(90000),
            },
            { fetchImpl, retries: 2 }
        );
    } catch (error) {
        if (error instanceof OpenAIError) throw error;
        throw new OpenAIError(error?.message || 'OpenAI could not be reached.', { code: 'OPENAI_UNREACHABLE' });
    }
    if (!response.ok) {
        const details = await readErrorBody(response);
        const code = response.status === 401 || response.status === 403
            ? 'AUTHENTICATION_REQUIRED'
            : response.status === 404 || details.code === 'model_not_found'
              ? 'MODEL_UNAVAILABLE'
              : details.code || 'OPENAI_REQUEST_FAILED';
        throw new OpenAIError(details.message, { status: response.status, code, type: details.type });
    }
    let data = {};
    try {
        data = await response.json();
    } catch {
        throw new OpenAIError('OpenAI returned an unreadable response.', { code: 'OPENAI_BAD_RESPONSE' });
    }
    const returned_model = String(data?.model || '');
    if (!returned_model) throw new OpenAIError('OpenAI did not return a model identifier.', { code: 'OPENAI_BAD_RESPONSE' });
    if (!returned_model.startsWith(configured_model)) {
        throw new OpenAIError(`OpenAI returned model "${returned_model}" instead of the configured model "${configured_model}". ASTRA does not substitute another model.`, {
            code: 'MODEL_MISMATCH',
            status: 502,
            response_id: data?.id || null,
        });
    }
    return { data, returned_model, response_id: data?.id || null, usage: extractUsage(data), cost_usd: estimateCostUsd(extractUsage(data)) };
};
