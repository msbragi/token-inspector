import { test } from 'node:test';
import assert from 'node:assert';
import { buildDistributionChartSvg, runMonteCarloRoll } from '../web/static/js/chart.js';

test('buildDistributionChartSvg returns valid SVG markup with cutoff lines (linear scale)', () => {
  const comparison = {
    tokens: [
      { token: 'hello', prob: 0.5 },
      { token: 'world', prob: 0.3 },
      { token: 'foo', prob: 0.2 }
    ],
    resultsA: { cutoffIndex: 1, cutoffProb: 0.25 },
    resultsB: { cutoffIndex: 2, cutoffProb: 0.1 }
  };

  const svg = buildDistributionChartSvg(comparison, { scale: 'linear', width: 600, height: 96 });

  assert.ok(svg.startsWith('<svg'), 'SVG should start with <svg');
  assert.ok(svg.includes('</svg>'), 'SVG should end with </svg>');
  assert.ok(svg.includes('stroke="#4f46e5"'), 'Should contain A cutoff color (indigo)');
  assert.ok(svg.includes('stroke="#0d9488"'), 'Should contain B cutoff color (teal)');
  assert.ok(svg.includes('No tokens to display') === false, 'Should not show empty state');
});

test('buildDistributionChartSvg returns valid SVG markup with cutoff lines (log scale)', () => {
  const comparison = {
    tokens: [
      { token: 'a', prob: 0.9 },
      { token: 'b', prob: 0.05 },
      { token: 'c', prob: 0.01 }
    ],
    resultsA: { cutoffIndex: 0, cutoffProb: 0.5 },
    resultsB: null
  };

  const svg = buildDistributionChartSvg(comparison, { scale: 'log', width: 800, height: 120 });

  assert.ok(svg.startsWith('<svg'), 'SVG should start with <svg');
  assert.ok(svg.includes('</svg>'), 'SVG should end with </svg>');
  assert.ok(svg.includes('stroke="#4f46e5"'), 'Should contain A cutoff marker');
  assert.ok(!svg.includes('stroke="#0d9488"'), 'Should not contain B cutoff if null');
});

test('buildDistributionChartSvg handles empty input gracefully', () => {
  const comparison = { tokens: [] };
  const svg = buildDistributionChartSvg(comparison);

  assert.ok(svg.includes('No tokens to display'), 'Empty state message should be present');
  assert.ok(svg.length < 500, 'Empty SVG should be minimal');
});

test('runMonteCarloRoll deterministic counts with injected RNG', () => {
  const tokens = [
    { token: 'x', afterA: 0.7 },
    { token: 'y', afterA: 0.3 }
  ];

  // Deterministic RNG that always returns 0.5
  const rng = () => 0.5;

  const result = runMonteCarloRoll(tokens, 'afterA', 10, rng);

  assert.strictEqual(result.draws, 10, 'Should have 10 draws');
  assert.ok(Array.isArray(result.results), 'Results should be an array');

  // With RNG always returning 0.5, sampling should be deterministic based on weight distribution
  const totalWeight = tokens.reduce((sum, t) => sum + t.afterA, 0);
  let r = 0.5 * totalWeight;
  let expectedToken = null;
  for (const token of tokens) {
    r -= token.afterA;
    if (r <= 0) {
      expectedToken = token.token;
      break;
    }
  }

  // All draws should pick the same token with this RNG
  assert.strictEqual(result.results.length, 1, 'Should have only one unique token');
  assert.strictEqual(result.results[0].token, expectedToken, 'Should match expected token');
  assert.strictEqual(result.results[0].count, 10, 'All 10 draws should pick same token');
});

test('runMonteCarloRoll sum of counts equals draws', () => {
  const tokens = [
    { token: 'alpha', afterB: 0.4 },
    { token: 'beta', afterB: 0.35 },
    { token: 'gamma', afterB: 0.25 }
  ];

  // Use a simple deterministic RNG for reproducibility
  let seed = 42;
  const rng = () => {
    seed = (seed * 9301 + 49297) % 233280;
    return seed / 233280;
  };

  const result = runMonteCarloRoll(tokens, 'afterB', 50, rng);

  assert.strictEqual(result.draws, 50, 'Should have 50 draws');

  const totalCount = result.results.reduce((sum, r) => sum + r.count, 0);
  assert.strictEqual(totalCount, 50, 'Sum of counts should equal draws');

  // Results should be sorted by count descending
  for (let i = 1; i < result.results.length; i++) {
    assert.ok(result.results[i - 1].count >= result.results[i].count, 'Results should be sorted by count desc');
  }
});

test('runMonteCarloRoll handles empty input', () => {
  const result = runMonteCarloRoll([], 'afterA', 100);

  assert.strictEqual(result.draws, 0, 'Should have 0 draws for empty input');
  assert.deepStrictEqual(result.results, [], 'Results should be empty array');
});

test('runMonteCarloRoll handles null/undefined tokens', () => {
  const result = runMonteCarloRoll(null, 'afterA', 100);

  assert.strictEqual(result.draws, 0, 'Should handle null gracefully');
  assert.deepStrictEqual(result.results, [], 'Results should be empty');
});