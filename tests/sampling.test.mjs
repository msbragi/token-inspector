import test from 'node:test';
import assert from 'node:assert';
import { computeSamplingComparison, sampleToken, formatToken, computeEntropyMetrics, computeSurprisal, formatBytesHex } from '../web/static/js/sampling.js';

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

test('computeEntropyMetrics handles uniform, greedy, and empty distributions', () => {
  const u2 = computeEntropyMetrics([0.5, 0.5]);
  assert.ok(Math.abs(u2.entropy - 1) < 1e-9);
  assert.ok(Math.abs(u2.perplexity - 2) < 1e-9);

  const u4 = computeEntropyMetrics([0.25, 0.25, 0.25, 0.25]);
  assert.ok(Math.abs(u4.entropy - 2) < 1e-9);
  assert.ok(Math.abs(u4.perplexity - 4) < 1e-9);

  const greedy = computeEntropyMetrics([1, 0, 0]);
  assert.strictEqual(greedy.entropy, 0);
  assert.strictEqual(greedy.perplexity, 1);

  const empty = computeEntropyMetrics([]);
  assert.strictEqual(empty.entropy, 0);
  assert.strictEqual(empty.perplexity, 0);
});

test('computeSurprisal handles valid and invalid probabilities', () => {
  assert.ok(Math.abs(computeSurprisal(0.5) - 1) < 1e-9);
  assert.ok(Math.abs(computeSurprisal(0.25) - 2) < 1e-9);
  assert.strictEqual(computeSurprisal(0), Infinity);
  assert.strictEqual(computeSurprisal(null), Infinity);
});

test('formatBytesHex handles ASCII, Italian accented, emoji, and explicit bytes', () => {
  const ascii = formatBytesHex('A');
  assert.strictEqual(ascii.hex, '41');
  assert.strictEqual(ascii.byteCount, 1);
  assert.strictEqual(ascii.isMultiByte, false);

  const accented = formatBytesHex('è');
  assert.strictEqual(accented.hex, 'C3 A8');
  assert.strictEqual(accented.byteCount, 2);
  assert.strictEqual(accented.charCount, 1);
  assert.strictEqual(accented.isMultiByte, true);

  const emoji = formatBytesHex('😀');
  assert.strictEqual(emoji.byteCount, 4);
  assert.strictEqual(emoji.charCount, 1);
  assert.strictEqual(emoji.isMultiByte, true);

  const explicit = formatBytesHex('x', [0xC3, 0xA0]);
  assert.strictEqual(explicit.hex, 'C3 A0');
  assert.strictEqual(explicit.byteCount, 2);
});

test('computeSamplingComparison returns entropy, perplexity, and surprisal', () => {
  const input = [
    { token: 'A', logprob: Math.log(0.4) },
    { token: 'B', logprob: Math.log(0.3) },
    { token: 'C', logprob: Math.log(0.2) },
    { token: 'D', logprob: Math.log(0.1) }
  ];
  const res = computeSamplingComparison(input, { temperature: 1, minPA: 0.5, minPB: 0.1 });
  assert.ok(res.baseEntropy > 1.8 && res.baseEntropy < 1.9);
  assert.ok(res.basePerplexity > 3.5);
  assert.strictEqual(res.entropyIsLowerBound, false);
  assert.ok(res.resultsA.entropy < res.resultsB.entropy);
  assert.ok(Math.abs(res.tokens[0].surprisal - (-Math.log2(0.4))) < 1e-6);
});

test('flags topPOutOfRange and tempTailUncertain on truncated distributions', () => {
  // Captured T=1 mass = 0.70 (tailMass = 0.30)
  const truncated = [
    { token: 'A', logprob: Math.log(0.4) },
    { token: 'B', logprob: Math.log(0.2) },
    { token: 'C', logprob: Math.log(0.1) }
  ];

  const topPExceeds = computeSamplingComparison(truncated, { temperature: 1.0, topP: 0.9, minPA: 0.5, minPB: 0.1 });
  assert.strictEqual(topPExceeds.topPOutOfRange, true);
  assert.strictEqual(topPExceeds.tempTailUncertain, false);
  assert.strictEqual(topPExceeds.resultsA.isApproximate, true);
  assert.strictEqual(topPExceeds.resultsB.isApproximate, true);

  const topPWithin = computeSamplingComparison(truncated, { temperature: 1.0, topP: 0.5, minPA: 0.5, minPB: 0.5 });
  assert.strictEqual(topPWithin.topPOutOfRange, false);
  assert.strictEqual(topPWithin.tempTailUncertain, false);
  assert.strictEqual(topPWithin.resultsA.isApproximate, false);

  const highTemp = computeSamplingComparison(truncated, { temperature: 1.5, topP: 1.0, minPA: 0.9, minPB: 0.9 });
  assert.strictEqual(highTemp.topPOutOfRange, false);
  assert.strictEqual(highTemp.tempTailUncertain, true);
  assert.strictEqual(highTemp.resultsA.isApproximate, true);

  // Full coverage (tailMass = 0) should not flag approximation even at T > 1
  const full = [
    { token: 'A', logprob: Math.log(0.6) },
    { token: 'B', logprob: Math.log(0.4) }
  ];
  const fullHighTemp = computeSamplingComparison(full, { temperature: 1.5, topP: 0.9, minPA: 0.1, minPB: 0.1 });
  assert.strictEqual(fullHighTemp.topPOutOfRange, false);
  assert.strictEqual(fullHighTemp.tempTailUncertain, false);
  assert.strictEqual(fullHighTemp.resultsA.isApproximate, false);
});
