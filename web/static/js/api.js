/**
 * OpenAI-compatible API client for Token Inspector.
 * Handles chat prefill, direct chat, and raw completion modes.
 */

/**
 * Build request target URL and headers based on proxy setting.
 * @param {string} baseUrl - Base URL of the API (e.g., 'http://127.0.0.1:8080/v1')
 * @param {string} path - API path (e.g., '/chat/completions')
 * @param {boolean} useProxy - Whether to use local proxy
 * @returns {{url: string, headers: Object}} Request URL and headers
 */
export function buildRequestTarget(baseUrl, path, useProxy) {
  const normalizedBase = (baseUrl || '').replace(/\/+$/, '');
  if (useProxy) {
    return {
      url: '/api/proxy',
      headers: {
        'X-Target-URL': normalizedBase + path
      }
    };
  } else {
    return {
      url: normalizedBase + path,
      headers: {}
    };
  }
}

/**
 * Return whether an error reports that logprobs are unsupported.
 * @param {Error|string|null|undefined} err - Error or error message
 * @returns {boolean} True for logprobs/top_logprobs support errors
 */
export function isLogprobsUnsupportedError(err) {
  let message;
  if (typeof err === 'string') {
    message = err;
  } else if (err && typeof err === 'object' && typeof err.message === 'string') {
    message = err.message;
  } else {
    return false;
  }

  if (!message || /\bAbortError\b/i.test(message)) return false;
  if (err && typeof err === 'object' && err.name === 'AbortError') return false;
  if (/\bHTTP\s+(?:401|403|500)\b/i.test(message)) return false;

  const mentionsLogprobs = /(?:top_logprobs|logprobs)/i.test(message);
  const mentionsUnsupported = /(?:unsupported|not\s+supported|unrecognized|invalid|not\s+allowed|does\s+not\s+support)/i.test(message);
  return mentionsLogprobs && mentionsUnsupported;
}

function withAuthHeaders(headers, apiKey) {
  const out = { ...headers, 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim()) {
    out['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  return out;
}

/**
 * Apply the requested thinking mode to chat template kwargs.
 * @param {Object} [extraBody] - Extra API request fields
 * @param {string} [thinking] - 'on', 'off', or another default value
 * @returns {Object} Extra body with enable_thinking when explicitly requested
 */
export function applyThinkingExtraBody(extraBody, thinking) {
  if (thinking !== 'on' && thinking !== 'off') return extraBody;
  return {
    ...(extraBody || {}),
    chat_template_kwargs: {
      ...(extraBody?.chat_template_kwargs || {}),
      enable_thinking: thinking === 'on'
    }
  };
}

/**
 * Builds an in-memory soft-prefill user prompt for engines with assistant_prefill disabled.
 * @param {string} userPrompt - Original user prompt
 * @param {string} prefix - Existing assistant reply prefix to continue from
 * @returns {string} Combined prompt string
 */
export function buildSoftPrefillPrompt(userPrompt, prefix) {
  const base = userPrompt || '';
  if (!prefix) return base;
  return `${base}\n\nContinue directly from the exact end of the following text without repeating it:\n${prefix}`;
}

/**
 * Deduplicates an echoed prefix from streamed soft-prefill output.
 * @param {string} prefix - Existing prefix already shown to the user
 * @param {string} generated - Raw generated text accumulated so far
 * @returns {{pending: boolean, continuation: string}} Deduplicated continuation state
 */
export function stripSoftPrefillEcho(prefix, generated) {
  const gen = generated || '';
  if (!prefix) return { pending: false, continuation: gen };
  if (!gen) return { pending: true, continuation: '' };

  if (gen.startsWith(prefix)) {
    return { pending: false, continuation: gen.slice(prefix.length) };
  }
  const trimmedPrefix = prefix.trimEnd();
  if (trimmedPrefix && gen.startsWith(trimmedPrefix)) {
    let rest = gen.slice(trimmedPrefix.length);
    const trailingSpaces = prefix.slice(trimmedPrefix.length);
    if (trailingSpaces && rest.startsWith(trailingSpaces)) {
      rest = rest.slice(trailingSpaces.length);
    }
    return { pending: false, continuation: rest };
  }
  if (prefix.startsWith(gen) || (trimmedPrefix && trimmedPrefix.startsWith(gen))) {
    return { pending: true, continuation: '' };
  }
  return { pending: false, continuation: gen };
}

/**
 * Build inspection payload for next-token prediction.
 * @param {Object} params - Input parameters
 * @param {string} params.mode - Mode: 'chat-prefill', 'chat-direct', or 'raw'
 * @param {string} params.model - Model name
 * @param {string} params.userPrompt - User's prompt
 * @param {string} params.assistantReply - Assistant's reply so far
 * @param {number} params.topLogprobs - Number of top logprobs to request
 * @returns {{path: string, body: Object}} API path and request body
 */
const PREFILL_ONLY_KEYS = new Set(['continue_final_message', 'add_generation_prompt', 'prefix']);

function filterExtraBody(extraBody, hasAssistantReply) {
  if (!extraBody || typeof extraBody !== 'object') return {};
  const out = {};
  for (const [k, v] of Object.entries(extraBody)) {
    if (!hasAssistantReply && PREFILL_ONLY_KEYS.has(k)) continue;
    out[k] = v;
  }
  return out;
}

/**
 * Resolve model-specific thinking open/close tags.
 * Supports explicit profile override, Gemma 4 (<|channel>thought\n / <channel|>), and default <think> / </think>.
 * @param {string} [modelName] - Model identifier
 * @param {Array<string>} [thinkTagsOverride] - Optional [openTag, closeTag] override from profile
 * @returns {[string, string]} [openTag, closeTag]
 */
export function resolveThinkTags(modelName, thinkTagsOverride) {
  if (Array.isArray(thinkTagsOverride) && thinkTagsOverride.length === 2) {
    return [String(thinkTagsOverride[0]), String(thinkTagsOverride[1])];
  }
  if (typeof modelName === 'string' && /gemma[-_ ]?4/i.test(modelName)) {
    return ['<|channel>thought\n', '<channel|>'];
  }
  return ['<think>', '</think>'];
}

/**
 * Translate standardized <think> / </think> tags into model-specific thinking tags.
 * @param {string} text - Assistant reply prefix containing optional <think> / </think> tags
 * @param {string} [modelName] - Model identifier
 * @param {Array<string>} [thinkTagsOverride] - Optional [openTag, closeTag] override
 * @returns {string} Translated text
 */
export function translateThinkTags(text, modelName, thinkTagsOverride) {
  if (!text || (!text.includes('<think>') && !text.includes('</think>'))) {
    return text || '';
  }
  const [openTag, closeTag] = resolveThinkTags(modelName, thinkTagsOverride);
  if (openTag === '<think>' && closeTag === '</think>') {
    return text;
  }
  let out = text;
  if (openTag.endsWith('\n')) {
    out = out.replace(/<think>\n/g, openTag);
  }
  out = out.replace(/<think>/g, openTag).replace(/<\/think>/g, closeTag);
  return out;
}

export function buildInspectPayload({ mode, model, userPrompt, assistantReply, topLogprobs, extraBody, thinking, thinkTags }) {
  const base = {
    model,
    max_tokens: 1,
    temperature: 1.0,
    logprobs: true,
    top_logprobs: topLogprobs
  };

  if (mode === 'chat-prefill') {
    const messages = [{ role: 'user', content: userPrompt }];
    if (assistantReply) {
      messages.push({ role: 'assistant', content: translateThinkTags(assistantReply, model, thinkTags) });
    }
    const thinkingBody = applyThinkingExtraBody(extraBody, thinking);
    return {
      path: '/chat/completions',
      body: { ...base, ...filterExtraBody(thinkingBody, Boolean(assistantReply)), messages }
    };
  } else if (mode === 'chat-direct') {
    const messages = [
      { role: 'user', content: userPrompt },
      { role: 'assistant', content: translateThinkTags('<think>\n</think>\n' + (assistantReply || ''), model, thinkTags) }
    ];
    const thinkingBody = applyThinkingExtraBody(extraBody, thinking);
    return {
      path: '/chat/completions',
      body: { ...base, ...filterExtraBody(thinkingBody, true), messages }
    };
  } else if (mode === 'raw') {
    return {
      path: '/completions',
      body: {
        model,
        prompt: userPrompt + (assistantReply || ''),
        max_tokens: 1,
        temperature: 1.0,
        logprobs: topLogprobs
      }
    };
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }
}

/**
 * Parse inspection response and extract normalized top logprobs.
 * @param {Object} json - API response JSON
 * @param {string} mode - Mode used for the request
 * @returns {{topLogprobs: Array, usage: Object, timings: Object}} Parsed data
 */
export function parseInspectResponse(json, mode) {
  if (mode === 'raw') {
    const choice = json.choices?.[0];
    if (!choice || !choice.logprobs) {
      throw new Error('Response missing logprobs for raw completion');
    }
    // llama.cpp returns chat-style logprobs.content[0].top_logprobs even on /v1/completions
    if (Array.isArray(choice.logprobs.content) && choice.logprobs.content[0]?.top_logprobs) {
      return {
        topLogprobs: choice.logprobs.content[0].top_logprobs.map(item => ({
          token: item.token,
          logprob: item.logprob,
          bytes: item.bytes || []
        })),
        usage: json.usage || {},
        timings: json.timings || {}
      };
    }
    // Legacy OpenAI completion format: choices[0].logprobs.tokens and .token_logprobs
    const tokens = choice.logprobs.tokens || [];
    const tokenLogprobs = choice.logprobs.token_logprobs || [];
    const firstTopMap = choice.logprobs.top_logprobs?.[0];

    let topLogprobs;
    if (firstTopMap && typeof firstTopMap === 'object' && !Array.isArray(firstTopMap)) {
      topLogprobs = Object.entries(firstTopMap).map(([token, logprob]) => ({
        token,
        logprob,
        bytes: []
      }));
    } else {
      topLogprobs = tokens.map((token, i) => ({
        token,
        logprob: tokenLogprobs[i] ?? 0,
        bytes: []
      }));
    }

    return {
      topLogprobs,
      usage: json.usage || {},
      timings: {} // Not available in raw format
    };
  } else {
    // Chat completion format: choices[0].logprobs.content[0].top_logprobs
    const choice = json.choices?.[0];
    if (!choice || !choice.logprobs || !choice.logprobs.content) {
      throw new Error('Response missing logprobs for chat completion');
    }
    const content = choice.logprobs.content[0];
    if (!content || !content.top_logprobs) {
      throw new Error('Response missing top_logprobs in content');
    }

    return {
      topLogprobs: content.top_logprobs.map(item => ({
        token: item.token,
        logprob: item.logprob,
        bytes: item.bytes || []
      })),
      usage: json.usage || {},
      timings: json.timings || {}
    };
  }
}

/**
 * Parse SSE lines from a buffer, handling chunked data and keep-alive comments.
 * @param {string} buffer - Accumulated SSE buffer
 * @returns {{lines: Array, remaining: string}} Parsed lines and remaining buffer
 */
export function parseSseLines(buffer) {
  const lines = [];
  let remaining = buffer;

  while (true) {
    const newlineIndex = remaining.indexOf('\n');
    if (newlineIndex === -1) break;

    const line = remaining.slice(0, newlineIndex).trim();
    remaining = remaining.slice(newlineIndex + 1);

    // Skip empty lines and keep-alive comments
    if (!line || line.startsWith(':')) continue;

    // Check for [DONE] signal
    if (line === 'data: [DONE]') {
      lines.push({ done: true });
      break;
    }

    // Parse data line
    if (line.startsWith('data: ')) {
      const jsonStr = line.slice(6);
      try {
        const payload = JSON.parse(jsonStr);
        lines.push({ done: false, payload });
      } catch (e) {
        // Skip malformed JSON
        console.warn('Failed to parse SSE data:', jsonStr);
      }
    }
  }

  return { lines, remaining };
}

/**
 * Fetch available models from the API.
 * @param {Object} config - Configuration object
 * @param {string} config.baseUrl - Base URL
 * @param {boolean} config.useProxy - Whether to use proxy
 * @param {Function} [fetchImpl=globalThis.fetch] - Fetch implementation (for testing)
 * @param {AbortSignal} [signal] - Abort signal
 * @returns {Promise<Array>} List of models
 */
export async function fetchConfig(signal, fetchImpl = globalThis.fetch) {
  try {
    const response = await fetchImpl('/api/config', { method: 'GET', signal });
    if (!response.ok) return null;
    return await response.json();
  } catch {
    return null;
  }
}

export async function generateAndInspect(config, input, params, signal, fetchImpl = globalThis.fetch) {
  const mode = input.mode || 'chat-prefill';
  const messages = [{ role: 'user', content: input.userPrompt || '' }];
  if (mode === 'chat-direct') {
    messages.push({ role: 'assistant', content: '<think>\n</think>\n' + (input.assistantReply || '') });
  } else if (input.assistantReply) {
    messages.push({ role: 'assistant', content: input.assistantReply });
  }

  const includeLogprobs = params.includeLogprobs !== false;
  const body = {
    model: input.model,
    messages,
    max_tokens: params.maxTokens ?? 48,
    temperature: params.temperature ?? 1.0,
    top_p: params.topP ?? 1.0,
    ...(params.minP !== undefined && { min_p: params.minP }),
    ...(includeLogprobs ? { logprobs: true, top_logprobs: input.topLogprobs ?? 20 } : {}),
    ...filterExtraBody(
      applyThinkingExtraBody(input.extraBody, input.thinking),
      Boolean(input.assistantReply) || mode === 'chat-direct'
    )
  };
  if (!includeLogprobs) {
    delete body.logprobs;
    delete body.top_logprobs;
  }

  const { url, headers } = buildRequestTarget(config.baseUrl, '/chat/completions', config.useProxy);
  const startedAt = Date.now();

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: withAuthHeaders(headers, config.apiKey),
    body: JSON.stringify(body),
    signal
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }

  const json = await response.json();
  const choice = json.choices?.[0];
  let steps;

  if (includeLogprobs) {
    const contentList = choice?.logprobs?.content;
    if (!Array.isArray(contentList) || contentList.length === 0) {
      throw new Error('Response missing per-token logprobs.content');
    }

    steps = contentList.map((entry) => ({
      token: entry.token,
      logprob: entry.logprob,
      topLogprobs: (entry.top_logprobs || []).map((item) => ({
        token: item.token,
        logprob: item.logprob,
        bytes: item.bytes || []
      }))
    }));
  } else {
    const reasoning = choice?.message?.reasoning_content;
    const content = choice?.message?.content;
    steps = [];
    if (typeof reasoning === 'string' && reasoning.length > 0) {
      steps.push({ token: reasoning, logprob: null, topLogprobs: [], isReasoning: true });
    }
    if (typeof content === 'string' && content.length > 0) {
      steps.push({ token: content, logprob: null, topLogprobs: [], isReasoning: false });
    }
  }

  return {
    content: choice?.message?.content || '',
    steps,
    usage: json.usage || {},
    elapsedMs: Date.now() - startedAt,
    requestPayload: body
  };
}

export async function fetchModels(config, signal, fetchImpl = globalThis.fetch) {
  const { url, headers } = buildRequestTarget(config.baseUrl, '/models', config.useProxy);
  const response = await fetchImpl(url, {
    method: 'GET',
    headers: withAuthHeaders(headers, config.apiKey),
    signal
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${response.statusText}`);
  }

  const json = await response.json();
  return json.data || [];
}

/**
 * Inspect next token probabilities.
 * @param {Object} config - Configuration object
 * @param {string} config.baseUrl - Base URL
 * @param {boolean} config.useProxy - Whether to use proxy
 * @param {Object} input - Input parameters for buildInspectPayload
 * @param {AbortSignal} [signal] - Abort signal
 * @param {Function} [fetchImpl=globalThis.fetch] - Fetch implementation (for testing)
 * @returns {Promise<Object>} Parsed inspection response
 */
export async function inspectNextToken(config, input, signal, fetchImpl = globalThis.fetch) {
  const { path, body } = buildInspectPayload(input);
  const { url, headers } = buildRequestTarget(config.baseUrl, path, config.useProxy);
  const startedAt = Date.now();

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: withAuthHeaders(headers, config.apiKey),
    body: JSON.stringify(body),
    signal
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }

  const json = await response.json();
  const parsed = parseInspectResponse(json, input.mode);
  return {
    ...parsed,
    elapsedMs: Date.now() - startedAt,
    requestPayload: body
  };
}

/**
 * Stream continuation tokens from the API.
 * @param {Object} config - Configuration object
 * @param {string} config.baseUrl - Base URL
 * @param {boolean} config.useProxy - Whether to use proxy
 * @param {Object} input - Input parameters
 * @param {Object} params - Additional parameters (temperature, min_p, max_tokens)
 * @param {Function} onDelta - Callback for each delta token
 * @param {AbortSignal} [signal] - Abort signal
 * @param {Function} [fetchImpl=globalThis.fetch] - Fetch implementation (for testing)
 */
export async function streamContinuation(config, input, params, onDelta, signal, fetchImpl = globalThis.fetch) {
  const mode = input.mode || 'chat-prefill';
  let path = '/chat/completions';
  let body;

  const maxTokens = params.maxTokens ?? 64;
  const excludeThinking = params.excludeThinkingFromMaxTokens && mode !== 'raw';
  let localController;

  if (mode === 'raw') {
    path = '/completions';
    body = {
      model: input.model,
      prompt: (input.userPrompt || '') + (input.assistantReply || ''),
      stream: true,
      temperature: params.temperature ?? 1.0,
      top_p: params.topP ?? 1.0,
      max_tokens: maxTokens,
      ...(params.minP !== undefined && { min_p: params.minP }),
      ...(params.topLogprobs ? { logprobs: params.topLogprobs } : {})
    };
  } else {
    const messages = [{ role: 'user', content: input.userPrompt || '' }];
    if (mode === 'chat-direct') {
      messages.push({ role: 'assistant', content: translateThinkTags('<think>\n</think>\n' + (input.assistantReply || ''), input.model, input.thinkTags) });
    } else if (input.assistantReply) {
      messages.push({ role: 'assistant', content: translateThinkTags(input.assistantReply, input.model, input.thinkTags) });
    }
    body = {
      model: input.model,
      messages,
      stream: true,
      temperature: params.temperature ?? 1.0,
      top_p: params.topP ?? 1.0,
      max_tokens: maxTokens + (excludeThinking ? (params.thinkingHeadroom ?? 4096) : 0),
      ...(params.minP !== undefined && { min_p: params.minP }),
      ...(params.topLogprobs ? { logprobs: true, top_logprobs: params.topLogprobs } : {}),
      ...filterExtraBody(
        applyThinkingExtraBody(input.extraBody, input.thinking),
        Boolean(input.assistantReply) || mode === 'chat-direct'
      )
    };
  }

  const { url, headers } = buildRequestTarget(config.baseUrl, path, config.useProxy);

  if (excludeThinking) {
    localController = new AbortController();
    if (signal?.aborted) localController.abort(signal.reason);
    signal?.addEventListener('abort', () => localController.abort(signal.reason), { once: true });
  }

  const response = await fetchImpl(url, {
    method: 'POST',
    headers: withAuthHeaders(headers, config.apiKey),
    body: JSON.stringify(body),
    signal: localController ? localController.signal : signal
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`HTTP ${response.status}: ${text}`);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let answerChunks = 0;
  let stoppedByAnswerCap = false;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const { lines, remaining } = parseSseLines(buffer);
      buffer = remaining;

      for (const line of lines) {
        if (line.done) {
          return;
        }
        const choice = line.payload?.choices?.[0];
        const deltaContent = choice?.delta?.content ?? choice?.text ?? '';
        const deltaReasoning = choice?.delta?.reasoning_content;
        const logprobEntry = choice?.logprobs?.content?.[0] || null;

        // Handle reasoning content (DeepSeek-R1 style)
        if (deltaReasoning !== undefined && deltaReasoning !== null) {
          onDelta(deltaReasoning, logprobEntry, true);
        }
        // Handle regular content
        if (deltaContent) {
          answerChunks += excludeThinking ? 1 : 0;
          onDelta(deltaContent, logprobEntry, false);
          if (excludeThinking && answerChunks >= maxTokens) {
            stoppedByAnswerCap = true;
            localController.abort();
            return;
          }
        }
      }
    }
  } catch (err) {
    if (!stoppedByAnswerCap || (err && err.name !== 'AbortError')) throw err;
  } finally {
    reader.releaseLock();
  }
}
