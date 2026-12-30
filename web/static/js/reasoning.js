/**
 * Pure reasoning / <think> parser and metrics for Token Inspector.
 */

import { computeSamplingComparison } from './sampling.js';

const OPEN_TAG = '<think>';
const CLOSE_TAG = '</think>';

function longestTagPrefixAtEnd(text, tag) {
  const maxLen = Math.min(text.length, tag.length - 1);
  for (let len = maxLen; len >= 1; len--) {
    if (text.endsWith(tag.slice(0, len))) {
      return len;
    }
  }
  return 0;
}

function getStepEntropy(step) {
  if (typeof step.entropy === 'number' && Number.isFinite(step.entropy)) {
    return step.entropy;
  }
  if (Array.isArray(step.topLogprobs) && step.topLogprobs.length > 0) {
    const comp = computeSamplingComparison(step.topLogprobs);
    return comp.baseEntropy;
  }
  return null;
}

/**
 * Splits a sequence of steps into "think" (reasoning) and "answer" segments,
 * detecting reasoning either via explicit `isReasoning` flags or inline
 * `<think>...</think>` tags across token boundaries.
 */
export function splitReasoningSteps(steps) {
  if (!Array.isArray(steps) || steps.length === 0) {
    return {
      hasReasoning: false,
      thinkSteps: [],
      answerSteps: [],
      thinkAvgEntropy: null,
      answerAvgEntropy: null
    };
  }

  const thinkSteps = [];
  const answerSteps = [];
  let hasReasoning = false;
  let inInlineThink = false;
  let tagBuffer = '';
  let lastMetaStep = null;

  const pushChunk = (target, text, baseStep, isReasoning) => {
    if (!text) return;
    target.push({ ...baseStep, token: text, isReasoning });
  };

  for (let idx = 0; idx < steps.length; idx++) {
    const step = steps[idx];
    const metaStep = { ...step, stepIndex: idx };
    const tokenText = typeof step.token === 'string' ? step.token : '';

    if (step.isReasoning === true) {
      // Flush any partial tag buffer first — it belongs to the previous context.
      if (tagBuffer) {
        pushChunk(inInlineThink ? thinkSteps : answerSteps, tagBuffer, lastMetaStep || metaStep, inInlineThink);
        tagBuffer = '';
      }
      hasReasoning = true;
      // Explicit reasoning tokens are always think steps.
      // Reset inline state so a subsequent non-reasoning token starts fresh in answer mode.
      inInlineThink = false;
      thinkSteps.push({ ...metaStep, isReasoning: true });
      continue;
    }

    if (step.isReasoning === false && !inInlineThink && !tagBuffer && !tokenText.includes('<')) {
      answerSteps.push({ ...metaStep, isReasoning: false });
      continue;
    }

    lastMetaStep = metaStep;
    let remaining = tagBuffer + tokenText;
    tagBuffer = '';

    while (remaining.length > 0) {
      const targetTag = inInlineThink ? CLOSE_TAG : OPEN_TAG;
      const tagIdx = remaining.indexOf(targetTag);

      if (tagIdx !== -1) {
        const before = remaining.slice(0, tagIdx);
        pushChunk(inInlineThink ? thinkSteps : answerSteps, before, metaStep, inInlineThink);
        remaining = remaining.slice(tagIdx + targetTag.length);
        inInlineThink = !inInlineThink;
        if (inInlineThink) hasReasoning = true;
        continue;
      }

      const partialLen = longestTagPrefixAtEnd(remaining, targetTag);
      if (partialLen > 0) {
        const safe = remaining.slice(0, remaining.length - partialLen);
        pushChunk(inInlineThink ? thinkSteps : answerSteps, safe, metaStep, inInlineThink);
        tagBuffer = remaining.slice(remaining.length - partialLen);
        remaining = '';
      } else {
        pushChunk(inInlineThink ? thinkSteps : answerSteps, remaining, metaStep, inInlineThink);
        remaining = '';
      }
    }
  }

  if (tagBuffer) {
    pushChunk(inInlineThink ? thinkSteps : answerSteps, tagBuffer, lastMetaStep || { token: tagBuffer }, inInlineThink);
  }

  const calcAvg = (arr) => {
    const vals = arr.map(getStepEntropy).filter(v => v !== null);
    if (vals.length === 0) return null;
    return vals.reduce((a, b) => a + b, 0) / vals.length;
  };

  return {
    hasReasoning,
    thinkSteps,
    answerSteps,
    thinkAvgEntropy: calcAvg(thinkSteps),
    answerAvgEntropy: calcAvg(answerSteps)
  };
}

/**
 * Builds a truncated <think>...</think>\n prefill string for what-if re-inspection.
 * Keeps only the first `keepCount` reasoning tokens from `thinkSteps`.
 */
export function buildTruncatedThinkPrefill(thinkSteps, keepCount) {
  if (!Array.isArray(thinkSteps)) return '';
  const safeKeep = Math.max(0, Math.min(keepCount, thinkSteps.length));
  const content = thinkSteps.slice(0, safeKeep).map(s => s.token || '').join('');
  return `<think>${content}</think>\n`;
}
