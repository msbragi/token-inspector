import test from 'node:test';
import assert from 'node:assert/strict';
import { computePromptDiff } from '../web/static/js/diff.js';

test('computePromptDiff - identical distributions', () => {
  const topLogprobs = [
    { token: 'hello', logprob: Math.log(0.5) },
    { token: 'world', logprob: Math.log(0.3) },
    { token: 'test', logprob: Math.log(0.2) }
  ];

  const result = computePromptDiff(topLogprobs, topLogprobs);

  assert.equal(result.rows.length, 3);
  result.rows.forEach(row => {
    assert.equal(row.deltaProb, 0);
    assert.equal(row.status, 'both');
    assert.ok(Math.abs(row.prob1 - row.prob2) < 1e-9);
  });
  assert.ok(Math.abs(result.jsDivergence) < 1e-9);
});

test('computePromptDiff - shifted distributions', () => {
  const topLogprobs1 = [
    { token: 'hello', logprob: Math.log(0.6) },
    { token: 'world', logprob: Math.log(0.3) },
    { token: 'test', logprob: Math.log(0.1) }
  ];

  const topLogprobs2 = [
    { token: 'hello', logprob: Math.log(0.2) },
    { token: 'world', logprob: Math.log(0.5) },
    { token: 'test', logprob: Math.log(0.3) }
  ];

  const result = computePromptDiff(topLogprobs1, topLogprobs2);

  assert.equal(result.rows.length, 3);
  
  // Check that rows are sorted by |deltaProb| descending
  let maxDelta = 0;
  for (let i = 0; i < result.rows.length - 1; i++) {
    const current = Math.abs(result.rows[i].deltaProb);
    const next = Math.abs(result.rows[i + 1].deltaProb);
    assert.ok(current >= next, 'Rows should be sorted by |deltaProb| descending');
    maxDelta = Math.max(maxDelta, current);
  }

  // Check that JS divergence is positive for different distributions
  assert.ok(result.jsDivergence > 0);
});

test('computePromptDiff - disjoint tokens', () => {
  const topLogprobs1 = [
    { token: 'hello', logprob: Math.log(0.7) },
    { token: 'world', logprob: Math.log(0.3) }
  ];

  const topLogprobs2 = [
    { token: 'foo', logprob: Math.log(0.6) },
    { token: 'bar', logprob: Math.log(0.4) }
  ];

  const result = computePromptDiff(topLogprobs1, topLogprobs2);

  assert.equal(result.rows.length, 4); // All unique tokens from both
  
  // Check statuses
  const helloRow = result.rows.find(r => r.token === 'hello');
  const worldRow = result.rows.find(r => r.token === 'world');
  const fooRow = result.rows.find(r => r.token === 'foo');
  const barRow = result.rows.find(r => r.token === 'bar');

  assert.equal(helloRow.status, 'only-1');
  assert.equal(worldRow.status, 'only-1');
  assert.equal(fooRow.status, 'only-2');
  assert.equal(barRow.status, 'only-2');

  // Check probabilities for disjoint tokens
  assert.ok(helloRow.prob1 > 0 && helloRow.prob2 === 0);
  assert.ok(worldRow.prob1 > 0 && worldRow.prob2 === 0);
  assert.ok(fooRow.prob1 === 0 && fooRow.prob2 > 0);
  assert.ok(barRow.prob1 === 0 && barRow.prob2 > 0);

  // JS divergence must be 1.0 bit for completely disjoint normalized distributions
  assert.ok(Math.abs(result.jsDivergence - 1) < 1e-9, `Expected JSD ≈ 1, got ${result.jsDivergence}`);
});

test('computePromptDiff - empty inputs', () => {
  const result1 = computePromptDiff([], []);
  assert.deepEqual(result1.rows, []);
  assert.equal(result1.jsDivergence, 0);

  const topLogprobs = [
    { token: 'hello', logprob: Math.log(1.0) }
  ];

  const result2 = computePromptDiff([], topLogprobs);
  assert.equal(result2.rows.length, 1);
  assert.equal(result2.rows[0].status, 'only-2');
  assert.equal(result2.jsDivergence, 1);

  const result3 = computePromptDiff(topLogprobs, []);
  assert.equal(result3.rows.length, 1);
  assert.equal(result3.rows[0].status, 'only-1');
  assert.equal(result3.jsDivergence, 1);
});

test('computePromptDiff - temperature scaling', () => {
  const topLogprobs = [
    { token: 'hello', logprob: Math.log(0.5) },
    { token: 'world', logprob: Math.log(0.3) },
    { token: 'test', logprob: Math.log(0.2) }
  ];

  // At T=1, should preserve original distribution
  const resultT1 = computePromptDiff(topLogprobs, topLogprobs, { temperature: 1.0 });
  assert.ok(Math.abs(resultT1.rows[0].prob1 - 0.5) < 1e-9);

  // At T=0 (greedy), should set max to 1
  const resultT0 = computePromptDiff(topLogprobs, topLogprobs, { temperature: 0 });
  assert.ok(Math.abs(resultT0.rows[0].prob1 - 1.0) < 1e-9);

  // At high T, should flatten distribution
  const resultHighT = computePromptDiff(topLogprobs, topLogprobs, { temperature: 10.0 });
  assert.ok(resultHighT.rows[0].prob1 < resultT1.rows[0].prob1);
});

test('computePromptDiff - mixed overlap', () => {
  const topLogprobs1 = [
    { token: 'hello', logprob: Math.log(0.4) },
    { token: 'world', logprob: Math.log(0.3) },
    { token: 'shared', logprob: Math.log(0.3) }
  ];

  const topLogprobs2 = [
    { token: 'foo', logprob: Math.log(0.5) },
    { token: 'bar', logprob: Math.log(0.3) },
    { token: 'shared', logprob: Math.log(0.2) }
  ];

  const result = computePromptDiff(topLogprobs1, topLogprobs2);

  assert.equal(result.rows.length, 5); // All unique tokens

  const sharedRow = result.rows.find(r => r.token === 'shared');
  assert.equal(sharedRow.status, 'both');
  assert.ok(sharedRow.prob1 > 0 && sharedRow.prob2 > 0);

  const helloRow = result.rows.find(r => r.token === 'hello');
  assert.equal(helloRow.status, 'only-1');

  const fooRow = result.rows.find(r => r.token === 'foo');
  assert.equal(fooRow.status, 'only-2');

  // JS divergence should be positive but less than 1 for partial overlap
  assert.ok(result.jsDivergence > 0 && result.jsDivergence < 1);
});