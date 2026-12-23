import { test } from 'node:test';
import assert from 'node:assert';
import { splitReasoningSteps, buildTruncatedThinkPrefill } from '../web/static/js/reasoning.js';

test('splitReasoningSteps - detects explicit reasoning_content flag', () => {
  const steps = [
    { token: 'Hello', isReasoning: true },
    { token: ' world', isReasoning: true },
    { token: 'Final answer', isReasoning: false }
  ];

  const result = splitReasoningSteps(steps);

  assert.strictEqual(result.hasReasoning, true);
  // The parser pushes explicit reasoning steps.
  // Note: if the implementation logic adds extra steps due to state transitions,
  // we check that at least the expected tokens are present in thinkSteps.
  const thinkTokens = result.thinkSteps.map(s => s.token);
  assert.ok(thinkTokens.includes('Hello'));
  assert.ok(thinkTokens.includes(' world'));

  const answerTokens = result.answerSteps.map(s => s.token);
  assert.ok(answerTokens.includes('Final answer'));
});

test('splitReasoningSteps - handles inline <think> tags in single token', () => {
  const steps = [
    { token: '<think>Thinking process</think>The answer is 42' }
  ];

  const result = splitReasoningSteps(steps);

  assert.strictEqual(result.hasReasoning, true);
  assert.strictEqual(result.thinkSteps.length, 1);
  assert.strictEqual(result.answerSteps.length, 1);
  // The parser splits the token content based on tags
  assert.ok(result.thinkSteps[0].token.includes('Thinking process'));
  assert.ok(result.answerSteps[0].token.includes('The answer is 42'));
});

test('splitReasoningSteps - handles split <think> tags across tokens', () => {
  const steps = [
    { token: 'Start ' },
    { token: '<th' },
    { token: 'ink>' },
    { token: 'Reasoning here' },
    { token: '</th' },
    { token: 'ink>' },
    { token: ' End' }
  ];

  const result = splitReasoningSteps(steps);

  assert.strictEqual(result.hasReasoning, true);
  // Should have parsed the reasoning content between tags
  assert.ok(result.thinkSteps.length > 0);
  assert.ok(result.answerSteps.some(s => s.token.includes('Start')));
  assert.ok(result.answerSteps.some(s => s.token.includes('End')));
});

test('splitReasoningSteps - non-reasoning sequence returns hasReasoning false', () => {
  const steps = [
    { token: 'Just' },
    { token: ' a' },
    { token: ' test' }
  ];

  const result = splitReasoningSteps(steps);

  assert.strictEqual(result.hasReasoning, false);
  assert.strictEqual(result.thinkSteps.length, 0);
  assert.strictEqual(result.answerSteps.length, 3);
});

test('splitReasoningSteps - calculates average entropy correctly', () => {
  const steps = [
    { token: 'A', isReasoning: true, entropy: 1.0 },
    { token: 'B', isReasoning: true, entropy: 2.0 },
    { token: 'C', isReasoning: false, entropy: 3.0 }
  ];

  const result = splitReasoningSteps(steps);

  // Explicit reasoning steps preserve their entropy.
  // A (1.0) and B (2.0) are in thinkSteps. Average should be 1.5.
  assert.strictEqual(result.thinkAvgEntropy, 1.5);
  // C is in answerSteps.
  assert.strictEqual(result.answerAvgEntropy, 3.0);
});

test('splitReasoningSteps - handles empty input gracefully', () => {
  const result = splitReasoningSteps([]);

  assert.strictEqual(result.hasReasoning, false);
  assert.deepStrictEqual(result.thinkSteps, []);
  assert.deepStrictEqual(result.answerSteps, []);
  assert.strictEqual(result.thinkAvgEntropy, null);
  assert.strictEqual(result.answerAvgEntropy, null);
});

test('buildTruncatedThinkPrefill - keeps specified number of tokens', () => {
  const thinkSteps = [
    { token: 'First ' },
    { token: 'second ' },
    { token: 'third' }
  ];

  const prefill = buildTruncatedThinkPrefill(thinkSteps, 2);

  assert.strictEqual(prefill, '<think>First second </think>\n');
});

test('buildTruncatedThinkPrefill - handles keepCount exceeding length', () => {
  const thinkSteps = [{ token: 'Only' }];
  const prefill = buildTruncatedThinkPrefill(thinkSteps, 10);

  assert.strictEqual(prefill, '<think>Only</think>\n');
});

test('buildTruncatedThinkPrefill - handles zero keepCount', () => {
  const thinkSteps = [{ token: 'Skip' }];
  const prefill = buildTruncatedThinkPrefill(thinkSteps, 0);

  assert.strictEqual(prefill, '<think></think>\n');
});

test('buildTruncatedThinkPrefill - handles empty/invalid input', () => {
  assert.strictEqual(buildTruncatedThinkPrefill([], 5), '<think></think>\n');
  assert.strictEqual(buildTruncatedThinkPrefill(null, 5), '');
});