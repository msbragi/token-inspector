/**
 * Empirical next-token estimator for Token Inspector.
 * Used when the inference engine does not expose logprobs: draws N stochastic
 * single-token samples at the configured temperature (default T=1.0) and
 * aggregates token frequencies into approximate probabilities.
 */

import { applyThinkingExtraBody, buildRequestTarget } from './api.js';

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
 * Build a single-token stochastic sampling payload (no logprobs fields).
 * @param {Object} params - Sampling parameters
 * @param {string} params.mode - Mode: 'chat-prefill', 'chat-direct', or 'raw'
 * @param {string} params.model - Model name
 * @param {string} params.userPrompt - User's prompt
 * @param {string} params.assistantReply - Assistant's reply so far
 * @param {Object} [params.extraBody] - Extra body fields to merge
 * @param {string} [params.thinking] - 'on', 'off', or another default value
 * @param {number} [params.temperature=1.0] - Sampling temperature
 * @returns {{path: string, body: Object}} API path and request body
 */
export function buildEmpiricalSamplePayload({ mode, model, userPrompt, assistantReply, extraBody, thinking, temperature = 1.0 }) {
  const base = {
    model,
    max_tokens: 1,
    temperature
  };

  if (mode === 'chat-prefill') {
    const messages = [{ role: 'user', content: userPrompt }];
    if (assistantReply) {
      messages.push({ role: 'assistant', content: assistantReply });
    }
    const thinkingBody = applyThinkingExtraBody(extraBody, thinking);
    return {
      path: '/chat/completions',
      body: { ...filterExtraBody(thinkingBody, Boolean(assistantReply)), ...base, messages }
    };
  } else if (mode === 'chat-direct') {
    const messages = [
      { role: 'user', content: userPrompt },
      { role: 'assistant', content: '<think>\n</think>\n' + (assistantReply || '') }
    ];
    const thinkingBody = applyThinkingExtraBody(extraBody, thinking);
    return {
      path: '/chat/completions',
      body: { ...filterExtraBody(thinkingBody, true), ...base, messages }
    };
  } else if (mode === 'raw') {
    return {
      path: '/completions',
      body: {
        ...filterExtraBody(extraBody, Boolean(assistantReply)),
        model,
        prompt: userPrompt + (assistantReply || ''),
        max_tokens: 1,
        temperature
      }
    };
  } else {
    throw new Error(`Unknown mode: ${mode}`);
  }
}

/**
 * Extract the generated token text from a sampling response.
 * @param {Object} json - API response JSON
 * @param {string} mode - Mode used for the request
 * @returns {string|null} Generated token text, or null if not extractable
 */
export function extractSampledToken(json, mode) {
  const choice = json?.choices?.[0];
  if (!choice) return null;

  if (mode === 'raw') {
    return typeof choice.text === 'string' && choice.text.length > 0 ? choice.text : null;
  }

  const content = choice.message?.content;
  if (typeof content === 'string' && content.length > 0) {
    return content;
  }
  const reasoning = choice.message?.reasoning_content;
  if (typeof reasoning === 'string' && reasoning.length > 0) {
    return reasoning;
  }
  return null;
}

/**
 * Aggregate sampled tokens into approximate next-token probabilities.
 * @param {Array<string|null|undefined>} samples - Sampled token strings
 * @returns {Array<{token: string, logprob: number, count: number, bytes: Array}>} Sorted by count desc, then alphabetically
 */
export function aggregateEmpiricalSamples(samples) {
  if (!Array.isArray(samples)) return [];

  const counts = new Map();
  let total = 0;
  for (const sample of samples) {
    if (typeof sample !== 'string' || sample.length === 0) continue;
    counts.set(sample, (counts.get(sample) || 0) + 1);
    total += 1;
  }

  if (total === 0) return [];

  const result = [];
  for (const [token, count] of counts) {
    const prob = count / total;
    result.push({
      token,
      logprob: Math.log(prob),
      count,
      bytes: []
    });
  }

  result.sort((a, b) => {
    if (b.count !== a.count) return b.count - a.count;
    return a.token.localeCompare(b.token);
  });

  return result;
}

function withAuthHeaders(headers, apiKey) {
  const out = { ...headers, 'Content-Type': 'application/json' };
  if (apiKey && apiKey.trim()) {
    out['Authorization'] = `Bearer ${apiKey.trim()}`;
  }
  return out;
}

function abortError() {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * Estimate the next-token distribution via stochastic sampling.
 * @param {Object} config - Configuration object
 * @param {string} config.baseUrl - Base URL
 * @param {boolean} config.useProxy - Whether to use proxy
 * @param {string} [config.apiKey] - API key
 * @param {Object} input - Input parameters for buildEmpiricalSamplePayload
 * @param {Object} [options] - Estimator options
 * @param {number} [options.draws=32] - Number of stochastic draws
 * @param {number} [options.concurrency=4] - Max concurrent requests
 * @param {number} [options.temperature=1.0] - Sampling temperature (also settable via input.temperature)
 * @param {Function} [onProgress] - Progress callback ({completed, total, failed})
 * @param {AbortSignal} [signal] - Abort signal
 * @param {Function} [fetchImpl=globalThis.fetch] - Fetch implementation (for testing)
 * @returns {Promise<Object>} Empirical estimate result, including `temperature`
 */
export async function estimateNextTokenEmpirical(config, input, options = {}, onProgress, signal, fetchImpl = globalThis.fetch) {
  const draws = Math.max(1, Math.floor(options.draws ?? 32));
  const concurrency = Math.max(1, Math.min(Math.floor(options.concurrency ?? 4), draws));
  const temperature = options.temperature ?? input.temperature ?? 1.0;

  const { path, body: requestPayload } = buildEmpiricalSamplePayload({ ...input, temperature });
  const { url, headers } = buildRequestTarget(config.baseUrl, path, config.useProxy);

  const startedAt = Date.now();
  const tokens = [];
  const errors = [];
  let completed = 0;
  let failed = 0;
  let nextIndex = 0;

  async function runDraw() {
    while (true) {
      if (signal?.aborted) throw abortError();
      const index = nextIndex++;
      if (index >= draws) return;

      let token = null;
      let error = null;
      try {
        const response = await fetchImpl(url, {
          method: 'POST',
          headers: withAuthHeaders(headers, config.apiKey),
          body: JSON.stringify(requestPayload),
          signal
        });
        if (!response.ok) {
          const text = await response.text();
          throw new Error(`HTTP ${response.status}: ${text}`);
        }
        const json = await response.json();
        token = extractSampledToken(json, input.mode);
      } catch (err) {
        if (signal?.aborted || (err && err.name === 'AbortError')) {
          throw abortError();
        }
        error = err;
      }

      if (token !== null) {
        tokens.push(token);
      } else if (error) {
        errors.push(error);
        failed += 1;
      }

      completed += 1;
      if (onProgress) {
        onProgress({ completed, total: draws, failed });
      }
    }
  }

  const workers = Array.from({ length: concurrency }, () => runDraw());
  await Promise.all(workers);

  if (tokens.length === 0 && errors.length > 0) {
    throw errors[0];
  }

  return {
    topLogprobs: aggregateEmpiricalSamples(tokens),
    sampleCount: tokens.length,
    failedCount: failed,
    elapsedMs: Date.now() - startedAt,
    requestPayload,
    temperature,
    isEmpirical: true
  };
}
