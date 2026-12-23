/**
 * Distribution curve SVG & Monte Carlo sampler module for Token Inspector.
 */

import { sampleToken } from './sampling.js';

/**
 * Generates a clean inline SVG string plotting the top-N token probabilities.
 * @param {Object} comparison - The comparison result from computeSamplingComparison.
 * @param {Object} options - Rendering options.
 * @param {string} options.scale - 'linear' or 'log'.
 * @param {number} options.width - SVG width in pixels.
 * @param {number} options.height - SVG height in pixels.
 * @returns {string} SVG markup string.
 */
export function buildDistributionChartSvg(comparison, { scale = 'linear', width = 600, height = 96 } = {}) {
  const tokens = comparison?.tokens || [];

  if (tokens.length === 0) {
    return `<svg width="100%" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">
      <text x="${width / 2}" y="${height / 2}" text-anchor="middle" fill="#94a3b8" font-family="sans-serif" font-size="12">No tokens to display</text>
    </svg>`;
  }

  // Determine Y-axis bounds and scaling function
  const probs = tokens.map(t => t.prob);
  const maxProb = Math.max(...probs);
  const minProb = scale === 'log' ? Math.max(1e-6, Math.min(...probs.filter(p => p > 0), 1e-4)) : 0;

  const margin = { top: 12, right: 16, bottom: 18, left: 42 };
  const plotW = width - margin.left - margin.right;
  const plotH = height - margin.top - margin.bottom;

  // X-axis: rank (index)
  const getX = (i) => margin.left + (i / Math.max(1, tokens.length - 1)) * plotW;

  // Y-axis: probability (linear or log10)
  const getY = (p) => {
    if (maxProb <= 0) return margin.top + plotH;
    if (scale === 'log') {
      const logP = Math.log10(Math.max(minProb, p));
      const logMin = Math.log10(minProb);
      const logMax = Math.log10(Math.max(minProb * 10, maxProb));
      const ratio = Math.max(0, Math.min(1, (logP - logMin) / (logMax - logMin || 1)));
      return margin.top + plotH - ratio * plotH;
    }
    const ratio = Math.max(0, Math.min(1, p / maxProb));
    return margin.top + plotH - ratio * plotH;
  };

  // Build path for probability curve + subtle area fill
  let pathD = `M ${getX(0).toFixed(1)} ${getY(tokens[0].prob).toFixed(1)}`;
  for (let i = 1; i < tokens.length; i++) {
    pathD += ` L ${getX(i).toFixed(1)} ${getY(tokens[i].prob).toFixed(1)}`;
  }
  const areaD = `${pathD} L ${getX(tokens.length - 1).toFixed(1)} ${(margin.top + plotH).toFixed(1)} L ${getX(0).toFixed(1)} ${(margin.top + plotH).toFixed(1)} Z`;

  // Build SVG structure (responsive width, crisp viewBox)
  let svg = `<svg width="100%" height="${height}" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">`;

  // Axes
  svg += `<line x1="${margin.left}" y1="${margin.top + plotH}" x2="${margin.left + plotW}" y2="${margin.top + plotH}" stroke="var(--border, #e2e8f0)" stroke-width="1" />`;
  svg += `<line x1="${margin.left}" y1="${margin.top}" x2="${margin.left}" y2="${margin.top + plotH}" stroke="var(--border, #e2e8f0)" stroke-width="1" />`;

  // Area + Probability curve
  svg += `<path d="${areaD}" fill="rgba(79, 70, 229, 0.08)" />`;
  svg += `<path d="${pathD}" fill="none" stroke="#4f46e5" stroke-width="1.8" />`;

  // Cutoff markers for A (indigo) and B (teal)
  const drawCutoff = (res, color, label, labelOffsetY) => {
    if (!res || res.cutoffIndex === null) return;
    const xCutoff = getX(res.cutoffIndex);
    const yCutoff = getY(res.cutoffProb);
    svg += `<line x1="${margin.left}" y1="${yCutoff.toFixed(1)}" x2="${(margin.left + plotW).toFixed(1)}" y2="${yCutoff.toFixed(1)}" stroke="${color}" stroke-opacity="0.35" stroke-width="1" stroke-dasharray="3,3" />`;
    svg += `<line x1="${xCutoff.toFixed(1)}" y1="${margin.top}" x2="${xCutoff.toFixed(1)}" y2="${margin.top + plotH}" stroke="${color}" stroke-width="1.3" stroke-dasharray="4,2" />`;
    svg += `<circle cx="${xCutoff.toFixed(1)}" cy="${yCutoff.toFixed(1)}" r="3" fill="${color}" />`;
    svg += `<text x="${Math.min(margin.left + plotW - 10, xCutoff + 4).toFixed(1)}" y="${(margin.top + labelOffsetY).toFixed(1)}" font-family="sans-serif" font-size="10" font-weight="700" fill="${color}">${label}</text>`;
  };

  drawCutoff(comparison.resultsA, '#4f46e5', 'A', 10);
  drawCutoff(comparison.resultsB, '#0d9488', 'B', 22);

  // Y-axis labels
  svg += `<text x="${margin.left - 5}" y="${margin.top + 8}" text-anchor="end" font-family="sans-serif" font-size="10" fill="#64748b">${(maxProb * 100).toFixed(0)}%</text>`;
  svg += `<text x="${margin.left - 5}" y="${margin.top + plotH}" text-anchor="end" font-family="sans-serif" font-size="10" fill="#64748b">${scale === 'log' ? 'log' : '0%'}</text>`;

  svg += `</svg>`;
  return svg;
}

/**
 * Simulates weighted samples using sampleToken.
 * @param {Array} tokens - Array of token objects with probability fields (e.g., afterA, afterB).
 * @param {string} key - The field to use for probabilities (default: 'afterA').
 * @param {number} draws - Number of random samples to draw (default: 100).
 * @param {Function} rng - Random number generator function (default: Math.random).
 * @returns {Object} Result object with draws count and sorted results.
 */
export function runMonteCarloRoll(tokens, key = 'afterA', draws = 100, rng = Math.random) {
  if (!Array.isArray(tokens) || tokens.length === 0) {
    return { draws: 0, results: [] };
  }

  const counts = new Map();

  for (let i = 0; i < draws; i++) {
    const sampled = sampleToken(tokens, key, rng);
    if (sampled) {
      const tokenStr = sampled.token;
      counts.set(tokenStr, (counts.get(tokenStr) || 0) + 1);
    }
  }

  // Convert to array and compute empirical probabilities
  const results = Array.from(counts.entries()).map(([token, count]) => {
    // Find the theoretical probability from the original tokens
    const origToken = tokens.find(t => t.token === token);
    const theoreticalProb = origToken ? (origToken[key] || 0) : 0;

    return {
      token,
      count,
      empiricalProb: count / draws,
      theoreticalProb
    };
  });

  // Sort by count descending
  results.sort((a, b) => b.count - a.count);

  return { draws, results };
}