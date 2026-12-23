/**
 * Pure sampling math engine for Token Inspector.
 */

/**
 * Computes the probability distribution and applies min-p filtering for two variants (A and B).
 * @param {Array<{token: string, logprob: number}>} topLogprobs - Raw top log probabilities from API.
 * @param {Object} params - Sampling parameters.
 * @param {number} params.temperature - Shared temperature (<=0 means greedy).
 * @param {number} params.minPA - Min-p threshold for variant A.
 * @param {number} params.minPB - Min-p threshold for variant B.
 * @returns {Object} Comparison result with filtered token lists and stats.
 */
export function computeSamplingComparison(topLogprobs, { temperature = 1.0, topP = 1.0, minPA = 0.05, minPB = 0.005 } = {}) {
  if (!Array.isArray(topLogprobs) || topLogprobs.length === 0) {
    return {
      tokens: [],
      capturedMass: 0,
      tailMass: 1,
      maxProb: 0,
      resultsA: { keptCount: 0, removedMass: 1, cutoffProb: 0, cutoffIndex: null, truncatedByTopN: false },
      resultsB: { keptCount: 0, removedMass: 1, cutoffProb: 0, cutoffIndex: null, truncatedByTopN: false }
    };
  }

  // 1. Base probabilities at T=1
  const p0 = topLogprobs.map(item => Math.exp(item.logprob));
  const sumP0 = p0.reduce((a, b) => a + b, 0);
  const capturedMass = Math.min(1, sumP0);
  const tailMass = Math.max(0, 1 - capturedMass);

  let tempProbs;
  let maxProb = 0;

  if (temperature <= 0) {
    const maxIdx = topLogprobs.reduce((maxI, item, i, arr) =>
      item.logprob > arr[maxI].logprob ? i : maxI, 0);
    tempProbs = topLogprobs.map((_, i) => (i === maxIdx ? 1 : 0));
    maxProb = 1;
  } else {
    const scaledLogprobs = topLogprobs.map(item => item.logprob / temperature);
    const maxScaled = Math.max(...scaledLogprobs);
    const exps = scaledLogprobs.map(lp => Math.exp(lp - maxScaled));
    const sumExps = exps.reduce((a, b) => a + b, 0);
    tempProbs = exps.map(e => (sumExps > 0 ? e / sumExps : 0));
    maxProb = Math.max(...tempProbs);
  }

  const baseTokens = topLogprobs.map((item, i) => ({
    ...item,
    prob: tempProbs[i],
    relative: maxProb > 0 ? tempProbs[i] / maxProb : 0
  })).sort((a, b) => b.prob - a.prob);

  // Shared top-p (nucleus) mask: keep top-1 plus tokens while cumulative prob before token < topP
  const clampedTopP = Math.max(0, Math.min(1, topP));
  let cumProb = 0;
  const keptByTopP = baseTokens.map((t, i) => {
    const ok = clampedTopP >= 1 || i === 0 || cumProb < clampedTopP;
    cumProb += t.prob;
    return ok;
  });

  const evaluateFilter = (minP) => {
    let keptSum = 0;
    let keptCount = 0;
    let cutoffIndex = null;
    const keptFlags = baseTokens.map((t, i) => {
      const isKept = (i === 0) || (keptByTopP[i] && t.relative >= minP);
      if (isKept) {
        keptSum += t.prob;
        keptCount += 1;
      } else if (cutoffIndex === null) {
        cutoffIndex = i;
      }
      return isKept;
    });

    const lastToken = baseTokens[baseTokens.length - 1];
    const truncatedByTopN = baseTokens.length > 0 &&
      lastToken.relative >= minP &&
      minP > 0 &&
      tailMass > 0.0001;

    return {
      keptFlags,
      keptSum,
      keptCount,
      removedMass: Math.max(0, Math.min(1, 1 - keptSum)),
      cutoffProb: maxProb * minP,
      cutoffIndex,
      truncatedByTopN
    };
  };

  const evalA = evaluateFilter(minPA);
  const evalB = evaluateFilter(minPB);

  const tokens = baseTokens.map((t, i) => ({
    ...t,
    keptA: evalA.keptFlags[i],
    keptB: evalB.keptFlags[i],
    afterA: evalA.keptFlags[i] && evalA.keptSum > 0 ? t.prob / evalA.keptSum : null,
    afterB: evalB.keptFlags[i] && evalB.keptSum > 0 ? t.prob / evalB.keptSum : null
  }));

  return {
    tokens,
    capturedMass,
    tailMass,
    maxProb,
    resultsA: {
      keptCount: evalA.keptCount,
      removedMass: evalA.removedMass,
      cutoffProb: evalA.cutoffProb,
      cutoffIndex: evalA.cutoffIndex,
      truncatedByTopN: evalA.truncatedByTopN
    },
    resultsB: {
      keptCount: evalB.keptCount,
      removedMass: evalB.removedMass,
      cutoffProb: evalB.cutoffProb,
      cutoffIndex: evalB.cutoffIndex,
      truncatedByTopN: evalB.truncatedByTopN
    }
  };
}

/**
 * Weighted random sample from kept tokens.
 */
export function sampleToken(tokens, key = 'afterA', rng = Math.random) {
  const validTokens = tokens.filter(t => t[key] !== null && t[key] > 0);
  if (validTokens.length === 0) return tokens[0];

  const totalWeight = validTokens.reduce((sum, t) => sum + t[key], 0);
  let r = rng() * totalWeight;

  for (const token of validTokens) {
    r -= token[key];
    if (r <= 0) return token;
  }
  return validTokens[validTokens.length - 1];
}

/**
 * Formats special characters in tokens for display.
 */
export function formatToken(token) {
  return token
    .replace(/ /g, '·')
    .replace(/\n/g, '↵')
    .replace(/\r/g, '␍')
    .replace(/\t/g, '⇥');
}