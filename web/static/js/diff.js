/**
 * A/B Prompt Diff Engine for Token Inspector.
 */

/**
 * Computes Jensen-Shannon divergence in bits between two probability distributions.
 * @param {number[]} probs1 - First distribution (must sum to 1 or be empty).
 * @param {number[]} probs2 - Second distribution (must sum to 1 or be empty).
 * @returns {number} JS divergence in bits (0..1), or NaN if invalid.
 */
function computeJSDivergence(probs1, probs2) {
  // Handle edge cases: both empty or one empty
  if (!Array.isArray(probs1) || !Array.isArray(probs2)) return NaN;
  if (probs1.length === 0 && probs2.length === 0) return 0;
  if (probs1.length === 0 || probs2.length === 0) return 1; // Max divergence when one is empty

  // Normalize to ensure they sum to 1 (in case of floating point drift)
  const sum1 = probs1.reduce((a, b) => a + b, 0);
  const sum2 = probs2.reduce((a, b) => a + b, 0);
  const norm1 = sum1 > 0 ? probs1.map(p => p / sum1) : [];
  const norm2 = sum2 > 0 ? probs2.map(p => p / sum2) : [];

  if (norm1.length !== norm2.length) {
    // If lengths differ, we can't compute standard JS; treat as max divergence
    return 1;
  }

  // Compute average distribution M = 0.5 * (P + Q)
  const M = norm1.map((p, i) => 0.5 * (p + norm2[i]));

  // KL(P || M) = sum p_i * log2(p_i / m_i)
  let klPM = 0;
  for (let i = 0; i < norm1.length; i++) {
    if (norm1[i] > 0 && M[i] > 0) {
      klPM += norm1[i] * Math.log2(norm1[i] / M[i]);
    }
  }

  // KL(Q || M) = sum q_i * log2(q_i / m_i)
  let klQM = 0;
  for (let i = 0; i < norm2.length; i++) {
    if (norm2[i] > 0 && M[i] > 0) {
      klQM += norm2[i] * Math.log2(norm2[i] / M[i]);
    }
  }

  // JS divergence = 0.5 * KL(P || M) + 0.5 * KL(Q || M)
  const jsDivergence = 0.5 * klPM + 0.5 * klQM;
  return Math.max(0, jsDivergence); // Clamp to non-negative due to floating point errors
}

/**
 * Normalizes a distribution at the given temperature.
 * @param {Array<{token: string, logprob: number}>} topLogprobs - Raw log probabilities.
 * @param {number} temperature - Temperature scaling factor (<=0 means greedy).
 * @returns {Array<{token: string, prob: number}>} Normalized token-probability pairs.
 */
function normalizeDistribution(topLogprobs, temperature = 1.0) {
  if (!Array.isArray(topLogprobs) || topLogprobs.length === 0) {
    return [];
  }

  // Base probabilities at T=1
  const p0 = topLogprobs.map(item => Math.exp(item.logprob));
  const sumP0 = p0.reduce((a, b) => a + b, 0);

  let tempProbs;
  if (temperature <= 0) {
    // Greedy: set max logprob to 1, others to 0
    const maxIdx = topLogprobs.reduce((maxI, item, i, arr) =>
      item.logprob > arr[maxI].logprob ? i : maxI, 0);
    tempProbs = topLogprobs.map((_, i) => (i === maxIdx ? 1 : 0));
  } else {
    // Scale logprobs by temperature and normalize
    const scaledLogprobs = topLogprobs.map(item => item.logprob / temperature);
    const maxScaled = Math.max(...scaledLogprobs);
    const exps = scaledLogprobs.map(lp => Math.exp(lp - maxScaled));
    const sumExps = exps.reduce((a, b) => a + b, 0);
    tempProbs = exps.map(e => (sumExps > 0 ? e / sumExps : 0));
  }

  return topLogprobs.map((item, i) => ({
    token: item.token,
    prob: tempProbs[i]
  })).sort((a, b) => b.prob - a.prob);
}

/**
 * Computes the diff between two prompt distributions.
 * @param {Array<{token: string, logprob: number}>} topLogprobs1 - First distribution's raw log probs.
 * @param {Array<{token: string, logprob: number}>} topLogprobs2 - Second distribution's raw log probs.
 * @param {Object} options - Diff options.
 * @param {number} options.temperature - Temperature for normalization (default: 1.0).
 * @returns {{rows: Array<{token: string, prob1: number, prob2: number, deltaProb: number, status: string}>, jsDivergence: number}} Diff result with rows and JS divergence.
 */
export function computePromptDiff(topLogprobs1, topLogprobs2, { temperature = 1.0 } = {}) {
  // Normalize both distributions
  const norm1 = normalizeDistribution(topLogprobs1, temperature);
  const norm2 = normalizeDistribution(topLogprobs2, temperature);

  // Handle empty inputs
  if (norm1.length === 0 && norm2.length === 0) {
    return { rows: [], jsDivergence: 0 };
  }
  if (norm1.length === 0 || norm2.length === 0) {
    const onlyTokens = norm1.length > 0 ? norm1 : norm2;
    const status = norm1.length > 0 ? 'only-1' : 'only-2';
    const rows = onlyTokens.map(t => ({
      token: t.token,
      prob1: norm1.find(x => x.token === t.token)?.prob || 0,
      prob2: norm2.find(x => x.token === t.token)?.prob || 0,
      deltaProb: (norm2.find(x => x.token === t.token)?.prob || 0) - (norm1.find(x => x.token === t.token)?.prob || 0),
      status
    }));
    return { rows, jsDivergence: 1 }; // Max divergence when one is empty
  }

  // Union all unique tokens from both distributions
  const tokenSet = new Set();
  norm1.forEach(t => tokenSet.add(t.token));
  norm2.forEach(t => tokenSet.add(t.token));
  const unionTokens = Array.from(tokenSet);

  // Build probability maps for quick lookup
  const probMap1 = new Map(norm1.map(t => [t.token, t.prob]));
  const probMap2 = new Map(norm2.map(t => [t.token, t.prob]));

  // Compute rows for each token in the union
  const rows = unionTokens.map(token => {
    const p1 = probMap1.get(token) || 0;
    const p2 = probMap2.get(token) || 0;
    const deltaProb = p2 - p1;

    let status;
    if (p1 > 0 && p2 > 0) {
      status = 'both';
    } else if (p1 > 0) {
      status = 'only-1';
    } else {
      status = 'only-2';
    }

    return { token, prob1: p1, prob2: p2, deltaProb, status };
  });

  // Sort by absolute delta probability descending
  rows.sort((a, b) => Math.abs(b.deltaProb) - Math.abs(a.deltaProb));

  // Compute JS divergence over the token-aligned union support
  const probs1 = unionTokens.map(token => probMap1.get(token) || 0);
  const probs2 = unionTokens.map(token => probMap2.get(token) || 0);
  const jsDivergence = computeJSDivergence(probs1, probs2);

  return { rows, jsDivergence };
}