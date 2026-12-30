import { test } from 'node:test';
import assert from 'node:assert/strict';

import { isLogprobsUnsupportedError, generateAndInspect } from '../web/static/js/api.js';
import {
  buildEmpiricalSamplePayload,
  extractSampledToken,
  aggregateEmpiricalSamples,
  estimateNextTokenEmpirical
} from '../web/static/js/empirical.js';

// ---------- isLogprobsUnsupportedError ----------

test('isLogprobsUnsupportedError detects Strata exact HTTP 400 payload', () => {
  const err = new Error('HTTP 400: {"error": {"type": "invalid_request_error", "message": "logprobs: not supported by the NemoChonk-Nano-95B-A7B engine"}}');
  assert.equal(isLogprobsUnsupportedError(err), true);
});

test('isLogprobsUnsupportedError detects OpenAI/generic variants', () => {
  assert.equal(isLogprobsUnsupportedError('logprobs is not supported for this model'), true);
  assert.equal(isLogprobsUnsupportedError('Unrecognized request argument supplied: top_logprobs'), true);
  assert.equal(isLogprobsUnsupportedError(new Error('top_logprobs is unsupported')), true);
  assert.equal(isLogprobsUnsupportedError('logprobs not allowed for this endpoint'), true);
  assert.equal(isLogprobsUnsupportedError('This model does not support logprobs'), true);
  assert.equal(isLogprobsUnsupportedError('invalid logprobs parameter'), true);
});

test('isLogprobsUnsupportedError returns false for negative cases', () => {
  assert.equal(isLogprobsUnsupportedError(null), false);
  assert.equal(isLogprobsUnsupportedError(undefined), false);
  assert.equal(isLogprobsUnsupportedError(''), false);
  assert.equal(isLogprobsUnsupportedError(new Error('HTTP 500: Internal Server Error')), false);
  assert.equal(isLogprobsUnsupportedError(new Error('HTTP 401: Unauthorized')), false);
  assert.equal(isLogprobsUnsupportedError(new Error('HTTP 403: Forbidden')), false);
  assert.equal(isLogprobsUnsupportedError(new DOMException('The operation was aborted', 'AbortError')), false);
  assert.equal(isLogprobsUnsupportedError(new Error('AbortError: logprobs not supported')), false);
  assert.equal(isLogprobsUnsupportedError(new Error('fetch failed: network error')), false);
  assert.equal(isLogprobsUnsupportedError(new Error('HTTP 400: {"error": {"message": "invalid temperature value"}}')), false);
  assert.equal(isLogprobsUnsupportedError('some random unrelated error'), false);
});

// ---------- generateAndInspect with includeLogprobs: false ----------

function mockJsonResponse(json, ok = true, status = 200) {
  return {
    ok,
    status,
    json: async () => json,
    text: async () => JSON.stringify(json)
  };
}

test('generateAndInspect omits logprobs fields and builds steps from message content', async () => {
  const captured = {};
  const fetchImpl = async (url, init) => {
    captured.url = url;
    captured.body = JSON.parse(init.body);
    return mockJsonResponse({
      choices: [{ message: { content: 'Hello world' } }],
      usage: { total_tokens: 5 }
    });
  };

  const config = { baseUrl: 'http://localhost:8080/v1', useProxy: false };
  const input = { mode: 'chat-prefill', model: 'test-model', userPrompt: 'Say hi', topLogprobs: 20 };
  const params = { includeLogprobs: false, maxTokens: 48, temperature: 1.0 };

  const result = await generateAndInspect(config, input, params, undefined, fetchImpl);

  assert.equal('logprobs' in captured.body, false);
  assert.equal('top_logprobs' in captured.body, false);
  assert.equal(result.steps.length, 1);
  assert.equal(result.steps[0].token, 'Hello world');
  assert.equal(result.steps[0].logprob, null);
  assert.deepEqual(result.steps[0].topLogprobs, []);
  assert.equal(result.content, 'Hello world');
});

test('generateAndInspect builds empty steps when content is empty and logprobs omitted', async () => {
  const fetchImpl = async () => mockJsonResponse({
    choices: [{ message: { content: '' } }]
  });

  const config = { baseUrl: 'http://localhost:8080/v1', useProxy: false };
  const input = { mode: 'chat-prefill', model: 'test-model', userPrompt: 'Say hi' };
  const params = { includeLogprobs: false };

  const result = await generateAndInspect(config, input, params, undefined, fetchImpl);
  assert.deepEqual(result.steps, []);
  assert.equal(result.content, '');
});

test('generateAndInspect still throws when logprobs requested but missing', async () => {
  const fetchImpl = async () => mockJsonResponse({
    choices: [{ message: { content: 'Hello' } }]
  });

  const config = { baseUrl: 'http://localhost:8080/v1', useProxy: false };
  const input = { mode: 'chat-prefill', model: 'test-model', userPrompt: 'Say hi' };
  const params = { includeLogprobs: true };

  await assert.rejects(
    generateAndInspect(config, input, params, undefined, fetchImpl),
    /Response missing per-token logprobs\.content/
  );
});

// ---------- buildEmpiricalSamplePayload ----------

test('buildEmpiricalSamplePayload chat-prefill omits logprobs fields', () => {
  const { path, body } = buildEmpiricalSamplePayload({
    mode: 'chat-prefill',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: 'Hi there'
  });
  assert.equal(path, '/chat/completions');
  assert.equal(body.temperature, 1.0);
  assert.equal(body.max_tokens, 1);
  assert.equal('logprobs' in body, false);
  assert.equal('top_logprobs' in body, false);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[0].role, 'user');
  assert.equal(body.messages[1].role, 'assistant');
});

test('buildEmpiricalSamplePayload chat-prefill without assistantReply', () => {
  const { path, body } = buildEmpiricalSamplePayload({
    mode: 'chat-prefill',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: ''
  });
  assert.equal(path, '/chat/completions');
  assert.equal(body.messages.length, 1);
  assert.equal('logprobs' in body, false);
  assert.equal('top_logprobs' in body, false);
});

test('buildEmpiricalSamplePayload chat-direct', () => {
  const { path, body } = buildEmpiricalSamplePayload({
    mode: 'chat-direct',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: 'thinking...'
  });
  assert.equal(path, '/chat/completions');
  assert.equal(body.temperature, 1.0);
  assert.equal(body.max_tokens, 1);
  assert.equal('logprobs' in body, false);
  assert.equal('top_logprobs' in body, false);
  assert.equal(body.messages.length, 2);
  assert.equal(body.messages[1].content, '<think>\n</think>\nthinking...');
});

test('buildEmpiricalSamplePayload raw', () => {
  const { path, body } = buildEmpiricalSamplePayload({
    mode: 'raw',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: ' world'
  });
  assert.equal(path, '/completions');
  assert.equal(body.prompt, 'Hello world');
  assert.equal(body.temperature, 1.0);
  assert.equal(body.max_tokens, 1);
  assert.equal('logprobs' in body, false);
  assert.equal('top_logprobs' in body, false);
});

test('buildEmpiricalSamplePayload filters prefill-only extraBody keys', () => {
  const { body } = buildEmpiricalSamplePayload({
    mode: 'chat-prefill',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: '',
    extraBody: { add_generation_prompt: true, temperature: 0.5, custom: 'x' }
  });
  assert.equal('add_generation_prompt' in body, false);
  assert.equal(body.custom, 'x');
  // temperature from extraBody is overridden by the base sampling values
  assert.equal(body.temperature, 1.0);
  assert.equal(body.max_tokens, 1);
});

test('buildEmpiricalSamplePayload uses custom temperature', () => {
  const { body } = buildEmpiricalSamplePayload({
    mode: 'chat-prefill',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: '',
    temperature: 0.7
  });
  assert.equal(body.temperature, 0.7);
  assert.equal(body.max_tokens, 1);
});

test('buildEmpiricalSamplePayload raw uses custom temperature', () => {
  const { body } = buildEmpiricalSamplePayload({
    mode: 'raw',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: ' world',
    temperature: 1.5
  });
  assert.equal(body.temperature, 1.5);
});

test('buildEmpiricalSamplePayload defaults temperature to 1.0', () => {
  const { body } = buildEmpiricalSamplePayload({
    mode: 'chat-direct',
    model: 'test-model',
    userPrompt: 'Hello',
    assistantReply: 'Hi'
  });
  assert.equal(body.temperature, 1.0);
});

test('buildEmpiricalSamplePayload throws on unknown mode', () => {
  assert.throws(
    () => buildEmpiricalSamplePayload({ mode: 'unknown', model: 'm', userPrompt: 'p' }),
    /Unknown mode/
  );
});

// ---------- extractSampledToken ----------

test('extractSampledToken raw mode', () => {
  assert.equal(extractSampledToken({ choices: [{ text: 'token' }] }, 'raw'), 'token');
  assert.equal(extractSampledToken({ choices: [{ text: '' }] }, 'raw'), null);
  assert.equal(extractSampledToken({ choices: [] }, 'raw'), null);
  assert.equal(extractSampledToken(null, 'raw'), null);
});

test('extractSampledToken chat mode', () => {
  assert.equal(
    extractSampledToken({ choices: [{ message: { content: 'token' } }] }, 'chat-prefill'),
    'token'
  );
  assert.equal(
    extractSampledToken({ choices: [{ message: { content: '', reasoning_content: 'reason' } }] }, 'chat-direct'),
    'reason'
  );
  assert.equal(
    extractSampledToken({ choices: [{ message: { content: '' } }] }, 'chat-prefill'),
    null
  );
  assert.equal(extractSampledToken({ choices: [] }, 'chat-prefill'), null);
});

// ---------- aggregateEmpiricalSamples ----------

test('aggregateEmpiricalSamples counts, sorts, and computes probabilities', () => {
  const samples = ['a', 'b', 'a', 'c', 'a', 'b'];
  const result = aggregateEmpiricalSamples(samples);
  assert.equal(result.length, 3);
  // 'a' appears 3 times, 'b' 2 times, 'c' 1 time
  assert.equal(result[0].token, 'a');
  assert.equal(result[0].count, 3);
  assert.equal(result[1].token, 'b');
  assert.equal(result[1].count, 2);
  assert.equal(result[2].token, 'c');
  assert.equal(result[2].count, 1);

  const total = samples.length;
  for (const entry of result) {
    assert.ok(Math.abs(Math.exp(entry.logprob) - entry.count / total) < 1e-12);
    assert.deepEqual(entry.bytes, []);
  }
});

test('aggregateEmpiricalSamples tie-breaks alphabetically', () => {
  const samples = ['b', 'a', 'c'];
  const result = aggregateEmpiricalSamples(samples);
  assert.deepEqual(result.map(r => r.token), ['a', 'b', 'c']);
});

test('aggregateEmpiricalSamples filters null, undefined, and empty strings', () => {
  const samples = ['a', null, undefined, '', 'a', 'b'];
  const result = aggregateEmpiricalSamples(samples);
  assert.equal(result.length, 2);
  assert.equal(result[0].token, 'a');
  assert.equal(result[0].count, 2);
  assert.equal(result[1].token, 'b');
  assert.equal(result[1].count, 1);
});

test('aggregateEmpiricalSamples returns [] for empty/invalid input', () => {
  assert.deepEqual(aggregateEmpiricalSamples([]), []);
  assert.deepEqual(aggregateEmpiricalSamples([null, undefined, '']), []);
  assert.deepEqual(aggregateEmpiricalSamples(null), []);
  assert.deepEqual(aggregateEmpiricalSamples(undefined), []);
  assert.deepEqual(aggregateEmpiricalSamples('not-an-array'), []);
});

// ---------- estimateNextTokenEmpirical ----------

function makeConfig() {
  return { baseUrl: 'http://localhost:8080/v1', useProxy: false };
}

function makeInput(mode = 'chat-prefill') {
  return { mode, model: 'test-model', userPrompt: 'Hello', assistantReply: '' };
}

test('estimateNextTokenEmpirical aggregates successful draws', async () => {
  let callCount = 0;
  const fetchImpl = async () => {
    callCount += 1;
    const tokens = ['a', 'b', 'a', 'c', 'a', 'b'];
    return mockJsonResponse({
      choices: [{ message: { content: tokens[(callCount - 1) % tokens.length] } }]
    });
  };

  const progress = [];
  const result = await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput(),
    { draws: 6, concurrency: 2 },
    (p) => progress.push(p),
    undefined,
    fetchImpl
  );

  assert.equal(callCount, 6);
  assert.equal(result.sampleCount, 6);
  assert.equal(result.failedCount, 0);
  assert.equal(result.isEmpirical, true);
  assert.equal(result.topLogprobs.length, 3);
  assert.equal(result.topLogprobs[0].token, 'a');
  assert.equal(result.topLogprobs[0].count, 3);
  assert.equal(result.requestPayload.temperature, 1.0);
  assert.equal(result.requestPayload.max_tokens, 1);
  assert.equal('logprobs' in result.requestPayload, false);
  assert.equal('top_logprobs' in result.requestPayload, false);

  assert.equal(progress.length, 6);
  assert.equal(progress[5].completed, 6);
  assert.equal(progress[5].total, 6);
  assert.equal(progress[5].failed, 0);
});

test('estimateNextTokenEmpirical caps concurrency', async () => {
  let active = 0;
  let maxActive = 0;
  const fetchImpl = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(r => setTimeout(r, 10));
    active -= 1;
    return mockJsonResponse({ choices: [{ message: { content: 'x' } }] });
  };

  await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput(),
    { draws: 10, concurrency: 3 },
    undefined,
    undefined,
    fetchImpl
  );

  assert.ok(maxActive <= 3, `maxActive=${maxActive} should be <= 3`);
});

test('estimateNextTokenEmpirical tolerates partial failures', async () => {
  let callCount = 0;
  const fetchImpl = async () => {
    callCount += 1;
    if (callCount % 3 === 0) {
      return { ok: false, status: 500, text: async () => 'server error' };
    }
    return mockJsonResponse({ choices: [{ message: { content: 'ok' } }] });
  };

  const progress = [];
  const result = await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput(),
    { draws: 6, concurrency: 2 },
    (p) => progress.push(p),
    undefined,
    fetchImpl
  );

  assert.equal(result.sampleCount, 4);
  assert.equal(result.failedCount, 2);
  assert.equal(progress.length, 6);
  assert.equal(progress[5].failed, 2);
});

test('estimateNextTokenEmpirical throws first error when all draws fail', async () => {
  const fetchImpl = async () => ({ ok: false, status: 500, text: async () => 'server error' });

  await assert.rejects(
    estimateNextTokenEmpirical(
      makeConfig(),
      makeInput(),
      { draws: 3, concurrency: 2 },
      undefined,
      undefined,
      fetchImpl
    ),
    /HTTP 500: server error/
  );
});

test('estimateNextTokenEmpirical handles abort before launch', async () => {
  const controller = new AbortController();
  controller.abort();

  let fetchCalled = false;
  const fetchImpl = async () => {
    fetchCalled = true;
    return mockJsonResponse({ choices: [{ message: { content: 'x' } }] });
  };

  await assert.rejects(
    estimateNextTokenEmpirical(
      makeConfig(),
      makeInput(),
      { draws: 4, concurrency: 2 },
      undefined,
      controller.signal,
      fetchImpl
    ),
    (err) => err.name === 'AbortError'
  );
  assert.equal(fetchCalled, false);
});

test('estimateNextTokenEmpirical handles abort during draws', async () => {
  const controller = new AbortController();
  let callCount = 0;
  const fetchImpl = async (url, init) => {
    callCount += 1;
    if (callCount === 2) controller.abort();
    return mockJsonResponse({ choices: [{ message: { content: 'x' } }] });
  };

  await assert.rejects(
    estimateNextTokenEmpirical(
      makeConfig(),
      makeInput(),
      { draws: 6, concurrency: 2 },
      undefined,
      controller.signal,
      fetchImpl
    ),
    (err) => err.name === 'AbortError'
  );
});

test('estimateNextTokenEmpirical returns custom temperature', async () => {
  const fetchImpl = async () => mockJsonResponse({ choices: [{ message: { content: 'x' } }] });

  const result = await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput(),
    { draws: 3, concurrency: 1, temperature: 0.8 },
    undefined,
    undefined,
    fetchImpl
  );

  assert.equal(result.temperature, 0.8);
  assert.equal(result.requestPayload.temperature, 0.8);
  assert.equal(result.sampleCount, 3);
});

test('estimateNextTokenEmpirical defaults temperature to 1.0', async () => {
  const fetchImpl = async () => mockJsonResponse({ choices: [{ message: { content: 'x' } }] });

  const result = await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput(),
    { draws: 3, concurrency: 1 },
    undefined,
    undefined,
    fetchImpl
  );

  assert.equal(result.temperature, 1.0);
  assert.equal(result.requestPayload.temperature, 1.0);
});

test('estimateNextTokenEmpirical raw mode extracts choice.text', async () => {
  const fetchImpl = async () => mockJsonResponse({ choices: [{ text: 'rawtoken' }] });

  const result = await estimateNextTokenEmpirical(
    makeConfig(),
    makeInput('raw'),
    { draws: 3, concurrency: 1 },
    undefined,
    undefined,
    fetchImpl
  );

  assert.equal(result.sampleCount, 3);
  assert.equal(result.topLogprobs[0].token, 'rawtoken');
  assert.equal(result.topLogprobs[0].count, 3);
});
