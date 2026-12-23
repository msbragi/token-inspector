import test from 'node:test';
import assert from 'node:assert';
import { computeSamplingComparison, sampleToken, formatToken } from '../web/static/js/sampling.js';

test('computeSamplingComparison handles empty and invalid inputs', () => {
  const empty = computeSamplingComparison([], { temperature: 1 });
  assert.strictEqual(empty.tokens.length, 0);
  
  const nullInput = computeSamplingComparison(null, { temperature: 1 });
  assert.strictEqual(nullInput.tokens.length, 0);
});

test('computeSamplingComparison T=1.0 (Base)', () => {
  const input = [
    { token: 'A', logprob: Math.log(0.5) },
    { token: 'B', logprob: Math.log(0.3) },
    { token: 'C', logprob: Math.log(0.2) }
  ];
  const res = computeSamplingComparison(input, { temperature: 1 });
  assert.ok(Math.abs(res.tokens[0].prob - 0.5) < 0.0001);
  assert.strictEqual(res.tokens[0].token, 'A');
});

test('computeSamplingComparison T=0 (Greedy)', () => {
  const input = [
    { token: 'Low', logprob: -5 },
    { token: 'High', logprob: -0.1 }
  ];
  const res = computeSamplingComparison(input, { temperature: 0 });
  assert.strictEqual(res.tokens[0].token, 'High');
  assert.strictEqual(res.tokens[0].prob, 1);
  assert.strictEqual(res.tokens[1].prob, 0);
});

test('min-p filtering and renormalization', () => {
  const input = [
    { token: 'A', logprob: Math.log(0.4) },
    { token: 'B', logprob: Math.log(0.3) },
    { token: 'C', logprob: Math.log(0.2) },
    { token: 'D', logprob: Math.log(0.1) }
  ];
  // minPA = 0.5 keeps A, B, C (0.4+0.3+0.2=0.9, removedMass=0.1); minPB = 0.1 keeps all 4
  const res = computeSamplingComparison(input, { temperature: 1, minPA: 0.5, minPB: 0.1 });

  assert.strictEqual(res.resultsA.keptCount, 3); // A, B, C kept
  assert.strictEqual(res.resultsA.cutoffIndex, 3); // D is first removed
  assert.ok(Math.abs(res.resultsA.removedMass - 0.1) < 0.0001);
  assert.ok(Math.abs(res.resultsA.cutoffProb - 0.2) < 0.0001);
  assert.strictEqual(res.resultsB.keptCount, 4);
  assert.strictEqual(res.resultsB.cutoffIndex, null);
  assert.strictEqual(res.tokens[3].afterA, null);
  assert.ok(Math.abs(res.tokens[3].afterB - 0.1) < 0.0001);

  const sumAfterA = res.tokens.reduce((sum, t) => sum + (t.afterA || 0), 0);
  const sumAfterB = res.tokens.reduce((sum, t) => sum + (t.afterB || 0), 0);
  assert.ok(Math.abs(sumAfterA - 1.0) < 0.0001);
  assert.ok(Math.abs(sumAfterB - 1.0) < 0.0001);
});

test('sampleToken determinism with injected RNG', () => {
  const tokens = [
    { token: 'X', afterA: 0.5 },
    { token: 'Y', afterA: 0.5 }
  ];
  // RNG always returns 0.1 -> should pick first token (weight 0.5)
  const mockRng = () => 0.1;
  assert.strictEqual(sampleToken(tokens, 'afterA', mockRng).token, 'X');
  
  // RNG always returns 0.9 -> should pick second token
  const mockRng2 = () => 0.9;
  assert.strictEqual(sampleToken(tokens, 'afterA', mockRng2).token, 'Y');
});

test('formatToken replacements', () => {
  assert.strictEqual(formatToken('hello world'), 'hello·world');
  assert.strictEqual(formatToken('line1\nline2\r\n'), 'line1↵line2␍↵');
  assert.strictEqual(formatToken('\tindent'), '⇥indent');
});

test('shared topP filters both A and B', () => {
  const input = [
    { token: 'A', logprob: Math.log(0.6) },
    { token: 'B', logprob: Math.log(0.25) },
    { token: 'C', logprob: Math.log(0.15) }
  ];
  // topP = 0.7 keeps A (cum 0 < 0.7 -> cum 0.6) and B (cum 0.6 < 0.7 -> cum 0.85), cuts C (cum 0.85 >= 0.7)
  const res = computeSamplingComparison(input, { temperature: 1, topP: 0.7, minPA: 0.01, minPB: 0.001 });
  assert.strictEqual(res.resultsA.keptCount, 2);
  assert.strictEqual(res.resultsB.keptCount, 2);
  assert.strictEqual(res.tokens[2].afterA, null);
  assert.strictEqual(res.tokens[2].afterB, null);
});