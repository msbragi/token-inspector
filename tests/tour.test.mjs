import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  validateTourScript,
  createTourState,
  pushBubble,
  updateActiveBubbleStatus,
  scaleDelay,
  computeStepDelay,
  evaluatePreflight
} from '../web/static/js/tour-engine.js';

describe('Tour Engine', () => {
  test('validates both external demo-en.json and demo-it.json scripts and keeps them in sync', () => {
    const enRaw = JSON.parse(readFileSync(resolve('web/static/tours/demo-en.json'), 'utf8'));
    const itRaw = JSON.parse(readFileSync(resolve('web/static/tours/demo-it.json'), 'utf8'));
    const en = validateTourScript(enRaw);
    const it = validateTourScript(itRaw);

    assert.strictEqual(en.valid, true, `EN errors: ${en.errors.join(', ')}`);
    assert.strictEqual(it.valid, true, `IT errors: ${it.errors.join(', ')}`);
    assert.strictEqual(en.script.id, 'demo-en');
    assert.strictEqual(en.script.lang, 'en');
    assert.strictEqual(it.script.id, 'demo-it');
    assert.strictEqual(it.script.lang, 'it');
    assert.strictEqual(en.script.defaults.maxBubbles, 5);
    assert.strictEqual(en.script.defaults.stepDelayMs, 2800);
    assert.strictEqual(en.script.steps.length, it.script.steps.length);
    assert.deepStrictEqual(
      en.script.steps.map((s) => s.id),
      it.script.steps.map((s) => s.id)
    );
  });

  test('rejects invalid tour scripts with clear errors', () => {
    assert.strictEqual(validateTourScript(null).valid, false);

    const bad = validateTourScript({
      id: 'bad',
      title: 'Bad',
      steps: [
        { action: 'click' },
        { action: 'type', target: '#user-prompt' },
        { action: 'fly', target: '#x' }
      ]
    });
    assert.strictEqual(bad.valid, false);
    assert.ok(bad.errors.length >= 3);
  });

  test('pushBubble enforces strict FIFO cap and marks previous active as done', () => {
    let queue = [];
    for (let i = 1; i <= 5; i++) {
      const r = pushBubble(queue, { uid: i, title: `Step ${i}`, action: 'click' }, 5);
      queue = r.queue;
      assert.strictEqual(r.evicted.length, 0);
    }

    assert.strictEqual(queue.length, 5);
    assert.strictEqual(queue[0].status, 'done');
    assert.strictEqual(queue[4].status, 'active');

    // 6th bubble should evict bubble #1
    const r6 = pushBubble(queue, { uid: 6, title: 'Step 6', action: 'note' }, 5);
    assert.strictEqual(r6.queue.length, 5);
    assert.strictEqual(r6.evicted.length, 1);
    assert.strictEqual(r6.evicted[0].uid, 1);
    assert.strictEqual(r6.queue[0].uid, 2);
    assert.strictEqual(r6.queue[4].uid, 6);
    assert.strictEqual(r6.queue[4].status, 'active');
    assert.strictEqual(r6.queue[3].status, 'done');
  });

  test('updateActiveBubbleStatus updates active/paused bubbles only', () => {
    let queue = [];
    queue = pushBubble(queue, { uid: 1, title: 'A' }, 5).queue;
    queue = pushBubble(queue, { uid: 2, title: 'B' }, 5).queue;

    const paused = updateActiveBubbleStatus(queue, 'paused');
    assert.strictEqual(paused[0].status, 'done');
    assert.strictEqual(paused[1].status, 'paused');

    const resumed = updateActiveBubbleStatus(paused, 'active');
    assert.strictEqual(resumed[1].status, 'active');
  });

  test('computeStepDelay and scaleDelay respect stepDelayMs, waitAfterMs, and speed', () => {
    const defaults = { stepDelayMs: 1800 };
    assert.strictEqual(computeStepDelay({ waitAfterMs: null }, defaults, 1), 1800);
    assert.strictEqual(computeStepDelay({ waitAfterMs: null }, defaults, 2), 900);
    assert.strictEqual(computeStepDelay({ waitAfterMs: null }, defaults, 0.75), 2400);
    assert.strictEqual(computeStepDelay({ waitAfterMs: 3000 }, defaults, 2), 1500);
    assert.strictEqual(computeStepDelay({ waitAfterMs: 0 }, defaults, 1), 0);
    assert.strictEqual(scaleDelay(-10, 1), 0);
  });

  test('createTourState initializes from script defaults', () => {
    const state = createTourState({ defaults: { maxBubbles: 4 }, steps: [{}, {}, {}] });
    assert.strictEqual(state.status, 'idle');
    assert.strictEqual(state.totalSteps, 3);
    assert.strictEqual(state.maxBubbles, 4);
    assert.strictEqual(state.speed, 1);
    assert.deepStrictEqual(state.bubbles, []);
  });

  test('evaluatePreflight reads existing UI connection state without duplicating probes', () => {
    assert.strictEqual(
      evaluatePreflight({ baseUrl: '', model: 'qwen', headerModelText: 'qwen', liveStatusText: 'Live · 120 ms' }).ok,
      false
    );
    assert.strictEqual(
      evaluatePreflight({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen', headerModelText: 'Disconnected', liveStatusText: 'Disconnected' }).ok,
      false
    );
    assert.strictEqual(
      evaluatePreflight({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen', headerModelText: 'qwen', liveStatusText: 'Error' }).ok,
      false
    );
    assert.strictEqual(
      evaluatePreflight({ baseUrl: 'http://127.0.0.1:8080/v1', model: '', headerModelText: 'Connecting...', liveStatusText: 'Idle' }).ok,
      false
    );
    assert.strictEqual(
      evaluatePreflight({ baseUrl: 'http://127.0.0.1:8080/v1', model: 'qwen', headerModelText: 'Local · qwen', liveStatusText: 'Live · 180 ms' }).ok,
      true
    );
  });
});
