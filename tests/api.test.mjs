import { describe, it } from 'node:test';
import assert from 'node:assert';
import { applyThinkingExtraBody, buildRequestTarget, buildInspectPayload, parseInspectResponse, parseSseLines, streamContinuation, buildSoftPrefillPrompt, stripSoftPrefillEcho, resolveThinkTags, translateThinkTags } from '../web/static/js/api.js';

describe('buildRequestTarget', () => {
  it('should return proxy URL and X-Target-URL header when useProxy is true', () => {
    const result = buildRequestTarget('http://127.0.0.1:8080/v1', '/chat/completions', true);
    assert.strictEqual(result.url, '/api/proxy');
    assert.deepStrictEqual(result.headers, { 'X-Target-URL': 'http://127.0.0.1:8080/v1/chat/completions' });
  });

  it('should return direct URL when useProxy is false', () => {
    const result = buildRequestTarget('http://127.0.0.1:8080/v1', '/chat/completions', false);
    assert.strictEqual(result.url, 'http://127.0.0.1:8080/v1/chat/completions');
    assert.deepStrictEqual(result.headers, {});
  });
});

describe('applyThinkingExtraBody', () => {
  it('should leave extra body unchanged by default', () => {
    const extraBody = { top_p: 0.9 };
    assert.strictEqual(applyThinkingExtraBody(extraBody, 'default'), extraBody);
  });

  it('should enable thinking and preserve existing chat template kwargs', () => {
    const result = applyThinkingExtraBody({ chat_template_kwargs: { custom: 'value' } }, 'on');
    assert.deepStrictEqual(result, {
      chat_template_kwargs: { custom: 'value', enable_thinking: true }
    });
  });

  it('should disable thinking when requested', () => {
    const result = applyThinkingExtraBody(undefined, 'off');
    assert.deepStrictEqual(result, {
      chat_template_kwargs: { enable_thinking: false }
    });
  });
});

describe('buildInspectPayload', () => {
  it('should build chat-prefill payload with user message only when no assistant reply', () => {
    const result = buildInspectPayload({
      mode: 'chat-prefill',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: '',
      topLogprobs: 20
    });

    assert.strictEqual(result.path, '/chat/completions');
    assert.strictEqual(result.body.model, 'test-model');
    assert.strictEqual(result.body.max_tokens, 1);
    assert.strictEqual(result.body.temperature, 1.0);
    assert.strictEqual(result.body.logprobs, true);
    assert.strictEqual(result.body.top_logprobs, 20);
    assert.strictEqual(result.body.messages.length, 1);
    assert.deepStrictEqual(result.body.messages[0], { role: 'user', content: 'Write a story.' });
  });

  it('should build chat-prefill payload with user and assistant messages when assistant reply exists', () => {
    const result = buildInspectPayload({
      mode: 'chat-prefill',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: 'Once upon a time',
      topLogprobs: 20
    });

    assert.strictEqual(result.path, '/chat/completions');
    assert.strictEqual(result.body.messages.length, 2);
    assert.deepStrictEqual(result.body.messages[0], { role: 'user', content: 'Write a story.' });
    assert.deepStrictEqual(result.body.messages[1], { role: 'assistant', content: 'Once upon a time' });
  });

  it('should build chat-direct payload with think tags prepended to assistant reply', () => {
    const result = buildInspectPayload({
      mode: 'chat-direct',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: 'Once upon a time',
      topLogprobs: 20
    });

    assert.strictEqual(result.path, '/chat/completions');
    assert.strictEqual(result.body.messages.length, 2);
    assert.deepStrictEqual(result.body.messages[0], { role: 'user', content: 'Write a story.' });
    assert.strictEqual(result.body.messages[1].role, 'assistant');
    assert.strictEqual(result.body.messages[1].content, '<think>\n</think>\nOnce upon a time');
  });

  it('should build raw completion payload', () => {
    const result = buildInspectPayload({
      mode: 'raw',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: 'Once upon a time',
      topLogprobs: 20
    });

    assert.strictEqual(result.path, '/completions');
    assert.strictEqual(result.body.model, 'test-model');
    assert.strictEqual(result.body.prompt, 'Write a story.Once upon a time');
    assert.strictEqual(result.body.max_tokens, 1);
    assert.strictEqual(result.body.temperature, 1.0);
    assert.strictEqual(result.body.logprobs, 20);
  });

  it('should apply thinking off and on to chat payloads', () => {
    const off = buildInspectPayload({
      mode: 'chat-prefill',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: '',
      topLogprobs: 20,
      thinking: 'off'
    });
    assert.deepStrictEqual(off.body.chat_template_kwargs, { enable_thinking: false });

    const on = buildInspectPayload({
      mode: 'chat-direct',
      model: 'test-model',
      userPrompt: 'Write a story.',
      assistantReply: 'Once upon a time',
      topLogprobs: 20,
      thinking: 'on',
      extraBody: { chat_template_kwargs: { custom: 'value' } }
    });
    assert.deepStrictEqual(on.body.chat_template_kwargs, { custom: 'value', enable_thinking: true });
  });

  it('should throw error for unknown mode', () => {
    assert.throws(() => {
      buildInspectPayload({
        mode: 'unknown-mode',
        model: 'test-model',
        userPrompt: 'Write a story.',
        assistantReply: '',
        topLogprobs: 20
      });
    }, /Unknown mode: unknown-mode/);
  });
});

describe('parseInspectResponse', () => {
  it('should parse chat completion response with logprobs', () => {
    const json = {
      choices: [{
        logprobs: {
          content: [{
            token: 'Hello',
            top_logprobs: [
              { token: 'Hello', logprob: -0.5, bytes: [72, 101, 108, 108, 111] },
              { token: 'Hi', logprob: -1.2, bytes: [72, 105] }
            ]
          }]
        }
      }],
      usage: { prompt_tokens: 10, completion_tokens: 1 },
      timings: { prediction_ms: 150 }
    };

    const result = parseInspectResponse(json, 'chat-prefill');

    assert.strictEqual(result.topLogprobs.length, 2);
    assert.deepStrictEqual(result.topLogprobs[0], { token: 'Hello', logprob: -0.5, bytes: [72, 101, 108, 108, 111] });
    assert.deepStrictEqual(result.topLogprobs[1], { token: 'Hi', logprob: -1.2, bytes: [72, 105] });
    assert.deepStrictEqual(result.usage, { prompt_tokens: 10, completion_tokens: 1 });
    assert.deepStrictEqual(result.timings, { prediction_ms: 150 });
  });

  it('should parse raw completion response with tokens and token_logprobs', () => {
    const json = {
      choices: [{
        logprobs: {
          tokens: ['Hello', 'world'],
          token_logprobs: [-0.5, -1.2],
          top_logprobs: [
            [{ token: 'Hello', logprob: -0.5 }],
            [{ token: 'world', logprob: -1.2 }]
          ]
        }
      }],
      usage: { prompt_tokens: 10, completion_tokens: 2 }
    };

    const result = parseInspectResponse(json, 'raw');

    assert.strictEqual(result.topLogprobs.length, 2);
    assert.deepStrictEqual(result.topLogprobs[0], { token: 'Hello', logprob: -0.5, bytes: [] });
    assert.deepStrictEqual(result.topLogprobs[1], { token: 'world', logprob: -1.2, bytes: [] });
    assert.deepStrictEqual(result.usage, { prompt_tokens: 10, completion_tokens: 2 });
    assert.deepStrictEqual(result.timings, {});
  });

  it('should throw error when chat response missing logprobs', () => {
    const json = {
      choices: [{
        text: 'Hello'
      }]
    };

    assert.throws(() => {
      parseInspectResponse(json, 'chat-prefill');
    }, /Response missing logprobs for chat completion/);
  });

  it('should throw error when raw response missing logprobs', () => {
    const json = {
      choices: [{
        text: 'Hello'
      }]
    };

    assert.throws(() => {
      parseInspectResponse(json, 'raw');
    }, /Response missing logprobs for raw completion/);
  });

  it('should throw error when chat response missing top_logprobs in content', () => {
    const json = {
      choices: [{
        logprobs: {
          content: [{
            token: 'Hello'
          }]
        }
      }]
    };

    assert.throws(() => {
      parseInspectResponse(json, 'chat-prefill');
    }, /Response missing top_logprobs in content/);
  });
});

describe('parseSseLines', () => {
  it('should parse single complete data line', () => {
    const buffer = 'data: {"choices":[{"delta":{"content":"Hello"}}]}\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 1);
    assert.strictEqual(result.lines[0].done, false);
    assert.deepStrictEqual(result.lines[0].payload, { choices: [{ delta: { content: 'Hello' } }] });
    assert.strictEqual(result.remaining, '');
  });

  it('should handle multiple data lines', () => {
    const buffer = 'data: {"choices":[{"delta":{"content":"Hello"}}]}\ndata: {"choices":[{"delta":{"content":" world"}}]}\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 2);
    assert.deepStrictEqual(result.lines[0].payload.choices[0].delta.content, 'Hello');
    assert.deepStrictEqual(result.lines[1].payload.choices[0].delta.content, ' world');
  });

  it('should ignore keep-alive comments', () => {
    const buffer = ': keep-alive\ndata: {"choices":[{"delta":{"content":"Hello"}}]}\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 1);
    assert.deepStrictEqual(result.lines[0].payload.choices[0].delta.content, 'Hello');
  });

  it('should ignore empty lines', () => {
    const buffer = '\n\ndata: {"choices":[{"delta":{"content":"Hello"}}]}\n\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 1);
    assert.deepStrictEqual(result.lines[0].payload.choices[0].delta.content, 'Hello');
  });

  it('should handle split TCP chunks (partial line)', () => {
    const buffer1 = 'data: {"choices":[{"delta":{"con';
    const result1 = parseSseLines(buffer1);
    assert.strictEqual(result1.lines.length, 0);
    assert.strictEqual(result1.remaining, buffer1);

    const buffer2 = result1.remaining + 'tent":"Hello"}}]}\n';
    const result2 = parseSseLines(buffer2);
    assert.strictEqual(result2.lines.length, 1);
    assert.deepStrictEqual(result2.lines[0].payload.choices[0].delta.content, 'Hello');
  });

  it('should detect [DONE] signal', () => {
    const buffer = 'data: {"choices":[{"delta":{"content":"Hello"}}]}\ndata: [DONE]\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 2);
    assert.strictEqual(result.lines[0].done, false);
    assert.strictEqual(result.lines[1].done, true);
  });

  it('should skip malformed JSON', () => {
    const buffer = 'data: {"invalid json}\ndata: {"choices":[{"delta":{"content":"Hello"}}]}\n';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 1);
    assert.deepStrictEqual(result.lines[0].payload.choices[0].delta.content, 'Hello');
  });

  it('should handle buffer with no complete lines', () => {
    const buffer = 'data: incomplete';
    const result = parseSseLines(buffer);

    assert.strictEqual(result.lines.length, 0);
    assert.strictEqual(result.remaining, buffer);
  });
});

describe('streamContinuation', () => {
  it('should cap answer chunks while excluding reasoning chunks', async () => {
    const events = [
      'data: {"choices":[{"delta":{"reasoning_content":"thinking"}}]}\n',
      'data: {"choices":[{"delta":{"content":"one"}}]}\n',
      'data: {"choices":[{"delta":{"content":"two"}}]}\n',
      'data: {"choices":[{"delta":{"content":"three"}}]}\n'
    ];
    let request;
    const fetchImpl = async (url, options) => {
      request = { url, options };
      const encoder = new TextEncoder();
      let index = 0;
      return {
        ok: true,
        body: {
          getReader() {
            return {
              async read() {
                if (index >= events.length) return { done: true };
                return { done: false, value: encoder.encode(events[index++]) };
              },
              releaseLock() {}
            };
          }
        }
      };
    };
    const deltas = [];

    await streamContinuation(
      { baseUrl: 'http://example.test/v1', useProxy: false },
      { mode: 'chat-prefill', model: 'test-model', userPrompt: 'Write a story.' },
      { maxTokens: 2, thinkingHeadroom: 128, excludeThinkingFromMaxTokens: true },
      (token, logprob, isReasoning) => deltas.push({ token, isReasoning }),
      undefined,
      fetchImpl
    );

    assert.strictEqual(JSON.parse(request.options.body).max_tokens, 130);
    assert.deepStrictEqual(deltas, [
      { token: 'thinking', isReasoning: true },
      { token: 'one', isReasoning: false },
      { token: 'two', isReasoning: false }
    ]);
  });
});

describe('soft prefill helpers', () => {
  it('buildSoftPrefillPrompt returns original prompt when prefix is empty', () => {
    assert.strictEqual(buildSoftPrefillPrompt('Write a story.', ''), 'Write a story.');
  });

  it('buildSoftPrefillPrompt appends continuation instruction with prefix', () => {
    const out = buildSoftPrefillPrompt('Write a story.', 'Anno 2049.');
    assert.ok(out.includes('Write a story.'));
    assert.ok(out.includes('Anno 2049.'));
  });

  it('stripSoftPrefillEcho strips echoed prefix and handles pending partial echo', () => {
    assert.deepStrictEqual(stripSoftPrefillEcho('Anno 2049.', 'Anno '), { pending: true, continuation: '' });
    assert.deepStrictEqual(
      stripSoftPrefillEcho('Anno 2049.', 'Anno 2049. Il cielo era blu.'),
      { pending: false, continuation: ' Il cielo era blu.' }
    );
    assert.deepStrictEqual(
      stripSoftPrefillEcho('Anno 2049.', ' Il cielo era blu.'),
      { pending: false, continuation: ' Il cielo era blu.' }
    );
  });
});

describe('think tag translation', () => {
  it('resolveThinkTags detects Gemma 4 and falls back to <think>', () => {
    assert.deepStrictEqual(resolveThinkTags('gemma4-4B:latest'), ['<|channel>thought\n', '<channel|>']);
    assert.deepStrictEqual(resolveThinkTags('gemma-4-12B-it-QAT-Q4_0.gguf'), ['<|channel>thought\n', '<channel|>']);
    assert.deepStrictEqual(resolveThinkTags('qwen3-32b'), ['<think>', '</think>']);
    assert.deepStrictEqual(resolveThinkTags('custom', ['[THK]', '[/THK]']), ['[THK]', '[/THK]']);
  });

  it('translateThinkTags maps <think>...</think> for Gemma 4 without duplicating newlines', () => {
    assert.strictEqual(
      translateThinkTags('<think>Dark and rainy.</think>The old lighthouse', 'gemma4-4B:latest'),
      '<|channel>thought\nDark and rainy.<channel|>The old lighthouse'
    );
    assert.strictEqual(
      translateThinkTags('<think>\nDark and rainy.\n</think>The old lighthouse', 'gemma4-4B:latest'),
      '<|channel>thought\nDark and rainy.\n<channel|>The old lighthouse'
    );
    assert.strictEqual(
      translateThinkTags('<think>Draft thought', 'qwen3-32b'),
      '<think>Draft thought'
    );
  });

  it('buildInspectPayload translates think tags in chat-prefill for Gemma 4', () => {
    const res = buildInspectPayload({
      mode: 'chat-prefill',
      model: 'gemma4-4B:latest',
      userPrompt: 'Write a story.',
      assistantReply: '<think>Dark mood.</think>The old lighthouse',
      topLogprobs: 20
    });
    assert.strictEqual(
      res.body.messages[1].content,
      '<|channel>thought\nDark mood.<channel|>The old lighthouse'
    );
  });
});
