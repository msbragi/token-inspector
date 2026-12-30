import { computeSamplingComparison, sampleToken, formatToken, computeSurprisal, formatBytesHex } from './sampling.js';
import { initTour } from './tour-ui.js';
import { fetchConfig, fetchModels, inspectNextToken, streamContinuation, isLogprobsUnsupportedError } from './api.js';
import { estimateNextTokenEmpirical } from './empirical.js';
import { buildDistributionChartSvg, runMonteCarloRoll } from './chart.js';
import { computePromptDiff } from './diff.js';
import { splitReasoningSteps, buildTruncatedThinkPrefill } from './reasoning.js';
import {
  createDefaultState,
  appendToken,
  undoToken,
  syncManualReply,
  resetSampling,
  filterTokens,
  forkBranch,
  deleteBranch,
  switchBranch,
  loadState,
  saveState
} from './state.js';

// Merge saved state safely with defaults
function initAppState() {
  const defaults = createDefaultState();
  const saved = loadState();
  const input = { ...defaults.input, ...(saved?.input || {}) };
  if (input.mode === 'chat-direct') input.mode = 'chat-prefill';
  return {
    connection: { ...defaults.connection, ...(saved?.connection || {}) },
    input,
    sampling: { ...defaults.sampling, ...(saved?.sampling || {}) },
    continuations: { ...defaults.continuations, ...(saved?.continuations || {}), running: false, items: [] },
    filter: { ...defaults.filter, ...(saved?.filter || {}) },
    branches: Array.isArray(saved?.branches) ? saved.branches : [],
    activeBranchId: saved?.activeBranchId ?? null
  };
}

let state = initAppState();
let serverConfig = null;
let activeProfileId = '';
let activeProfile = {
  assistant_prefill: false,
  raw_completions: false,
  extra_body: null
};
let sequenceSteps = [];
let revealedCount = 0;
let activeSequenceIdx = -1;
let lastTopLogprobs = [];
let lastComparison = null;
let modelContextLength = null;
let modelVocabSize = null;
let inspectAbortController = null;
let modelsAbortController = null;
let lastLoadedModelsUrl = '';
let isCheckingModels = false;
let hasValidModel = false;
let inspectDebounceTimer = null;
let runLoopActive = false;
let contAbortController = null;
let fillAbortController = null;
let activeFillVariant = null;
let seqViewMode = 'plain';
let contViewMode = 'plain';
let logprobsUnsupported = false;
let empiricalMeta = null;
let empiricalAbortController = null;

const el = {
  // Header & settings
  settingsToggle: document.getElementById('settings-toggle'),
  headerModelName: document.getElementById('header-model-name'),
  settingsPopover: document.getElementById('settings-popover'),
  settingsBackdrop: document.getElementById('settings-backdrop'),
  settingsClose: document.getElementById('settings-close'),
  profileSelect: document.getElementById('profile-select'),
  baseUrl: document.getElementById('base-url'),
  apiKey: document.getElementById('api-key'),
  modelSelect: document.getElementById('model-select'),
  refreshModels: document.getElementById('refresh-models'),
  topLogprobs: document.getElementById('top-logprobs'),
  useProxy: document.getElementById('use-proxy'),
  settingsStatus: document.getElementById('settings-status'),
  settingsApply: document.getElementById('settings-apply'),
  logprobsUnavailablePill: document.getElementById('logprobs-unavailable-pill'),
  logprobsModeBubble: document.getElementById('logprobs-mode-bubble'),
  empiricalBar: document.getElementById('empirical-bar'),
  empiricalAuto: document.getElementById('empirical-auto'),
  empiricalDraws: document.getElementById('empirical-draws'),
  empiricalRun: document.getElementById('empirical-run'),
  empiricalStop: document.getElementById('empirical-stop'),
  empiricalProgress: document.getElementById('empirical-progress'),
  empiricalBarText: document.getElementById('empirical-bar-text'),

  // Input card
  inputMode: document.getElementById('input-mode'),
  clearBoth: document.getElementById('clear-both'),
  userPrompt: document.getElementById('user-prompt'),
  undoToken: document.getElementById('undo-token'),
  assistantReply: document.getElementById('assistant-reply'),
  prefillBadge: document.getElementById('prefill-badge'),
  modeHint: document.getElementById('mode-hint'),
  clearReply: document.getElementById('clear-reply'),
  tokenUsageSummary: document.getElementById('token-usage-summary'),
  modelInputJson: document.getElementById('model-input-json'),

  // Sampling card
  resetSampling: document.getElementById('reset-sampling'),
  tempSlider: document.getElementById('temp-slider'),
  tempInput: document.getElementById('temp-input'),
  toppSlider: document.getElementById('topp-slider'),
  toppInput: document.getElementById('topp-input'),
  minpaSlider: document.getElementById('minpa-slider'),
  minpaInput: document.getElementById('minpa-input'),
  minpbSlider: document.getElementById('minpb-slider'),
  minpbInput: document.getElementById('minpb-input'),

  // Next token panel
  liveStatus: document.getElementById('live-status'),
  liveStatusText: document.getElementById('live-status-text'),
  errorBanner: document.getElementById('error-banner'),
  cardAMinP: document.getElementById('card-a-minp'),
  cardAKept: document.getElementById('card-a-kept'),
  cardABar: document.getElementById('card-a-bar'),
  cardAMeta: document.getElementById('card-a-meta'),
  cardATrunc: document.getElementById('card-a-trunc'),
  sampleA: document.getElementById('sample-a'),
  fillA: document.getElementById('fill-a'),
  cardBMinP: document.getElementById('card-b-minp'),
  cardBKept: document.getElementById('card-b-kept'),
  cardBBar: document.getElementById('card-b-bar'),
  cardBMeta: document.getElementById('card-b-meta'),
  cardBTrunc: document.getElementById('card-b-trunc'),
  sampleB: document.getElementById('sample-b'),
  fillB: document.getElementById('fill-b'),

  // Continuations
  contCount: document.getElementById('cont-count'),
  contMaxTokens: document.getElementById('cont-max-tokens'),
  thinkingModeToggle: document.getElementById('thinking-mode-toggle'),
  excludeThinkingMax: document.getElementById('exclude-thinking-max'),
  generateA: document.getElementById('generate-a'),
  generateB: document.getElementById('generate-b'),
  stopCont: document.getElementById('stop-cont'),
  contPanel: document.getElementById('continuations-panel'),
  contTitle: document.getElementById('continuations-title'),
  contCutSummary: document.getElementById('continuations-cut-summary'),
  contViewMode: document.getElementById('cont-view-mode'),
  clearCont: document.getElementById('clear-continuations'),
  contList: document.getElementById('continuations-list'),

  // Sequence panel (single-pass Generate & Inspect)
  seqPanel: document.getElementById('sequence-panel'),
  seqTitle: document.getElementById('sequence-title'),
  clearSeq: document.getElementById('clear-sequence'),
  seqChips: document.getElementById('sequence-chips'),
  seqViewMode: document.getElementById('seq-view-mode'),

  // Table & filters
  tokenSearch: document.getElementById('token-search'),
  tokenFilter: document.getElementById('token-filter'),
  chartToggle: document.getElementById('chart-toggle'),
  distChartPanel: document.getElementById('dist-chart-panel'),
  distChartSvg: document.getElementById('dist-chart-svg'),
  rollSummary: document.getElementById('roll-summary'),
  massSummary: document.getElementById('mass-summary'),
  tokenTbody: document.getElementById('token-tbody'),
  loadMoreWrap: document.getElementById('load-more-wrap'),
  loadMoreTokens: document.getElementById('load-more-tokens'),
  tokenPopover: document.getElementById('token-popover'),

  // Compare workspace
  workspaceModeToggle: document.getElementById('workspace-mode-toggle'),
  mainWorkspace: document.querySelector('.workspace'),
  compareWorkspace: document.getElementById('compare-workspace'),
  promptAInput: document.getElementById('prompt-a-input'),
  promptBInput: document.getElementById('prompt-b-input'),
  clearPromptABtn: document.getElementById('clear-prompt-a-btn'),
  clearPromptBBtn: document.getElementById('clear-prompt-b-btn'),
  compareBtn: document.getElementById('compare-btn')
};

const MODE_HINTS = {
  'chat-prefill': 'Chat mode continues from your reply prefix via /chat/completions.',
  'raw': '⚠ Raw mode: sends User prompt + Assistant reply verbatim to /completions with no chat template. Best for base models or raw tokenizer tests.'
};

function persist() {
  saveState({
    ...state,
    continuations: {
      count: state.continuations.count,
      maxNewTokens: state.continuations.maxNewTokens,
      excludeThinkingFromMaxTokens: state.continuations.excludeThinkingFromMaxTokens,
      running: false,
      items: []
    }
  });
}

function setLiveStatus(kind, text) {
  el.liveStatus.className = `live-status ${kind}`;
  el.liveStatusText.textContent = text;
}

function setLogprobsUnavailable(unavailable, reason = '') {
  logprobsUnsupported = Boolean(unavailable);
  el.logprobsUnavailablePill?.classList.toggle('hidden', !logprobsUnsupported);
  el.empiricalBar?.classList.toggle('hidden', !logprobsUnsupported);
  if (el.empiricalBarText) {
    el.empiricalBarText.textContent = `Logprobs not available on this model — estimate next-token distribution empirically (T=${state.sampling.temperature}):`;
  }
  if (el.logprobsModeBubble) {
    el.logprobsModeBubble.textContent = empiricalMeta
      ? (empiricalMeta.temperature !== state.sampling.temperature
        ? `Empirical (${empiricalMeta.sampleCount}×, T=${empiricalMeta.temperature} → ${state.sampling.temperature})`
        : `Empirical (${empiricalMeta.sampleCount}×, T=${empiricalMeta.temperature})`)
      : 'Empirical fallback';
  }
}

function resetLogprobsCapabilities() {
  empiricalAbortController?.abort();
  empiricalAbortController = null;
  empiricalMeta = null;
  setLogprobsUnavailable(false);
}

function showError(msg, isInfo = false) {
  if (!msg) {
    el.errorBanner.classList.add('hidden');
    el.errorBanner.classList.remove('info');
    el.errorBanner.textContent = '';
    return;
  }
  el.errorBanner.classList.remove('hidden');
  el.errorBanner.classList.toggle('info', isInfo);
  el.errorBanner.textContent = msg;
}

function fmtPct(v) {
  return `${(v * 100).toFixed(2)}%`;
}

function updateHeaderPill() {
  const profLabel = serverConfig?.profiles?.[activeProfileId]?.label || '';
  const modelName = state.connection.model || 'Select model';
  el.headerModelName.textContent = profLabel ? `${profLabel} · ${modelName}` : modelName;
}

function updateModeHintAndOptions() {
  if (state.input.mode === 'chat-direct') {
    state.input.mode = 'chat-prefill';
    el.inputMode.value = 'chat-prefill';
  }
  const rawOpt = el.inputMode.querySelector('option[value="raw"]');
  if (rawOpt) {
    rawOpt.disabled = !activeProfile.raw_completions;
    if (!activeProfile.raw_completions && state.input.mode === 'raw') {
      state.input.mode = 'chat-prefill';
      el.inputMode.value = 'chat-prefill';
    }
  }
  el.prefillBadge.classList.toggle('hidden', Boolean(activeProfile.assistant_prefill));
  const isRaw = state.input.mode === 'raw';
  el.modeHint.classList.toggle('mode-hint-warn', isRaw);
  const baseHint = MODE_HINTS[state.input.mode] || '';
  el.modeHint.textContent = (activeProfile.assistant_prefill || isRaw)
    ? baseHint
    : 'Prefill is disabled in this profile: Generate A/B starts from User prompt.';
}

function resetSequenceBuffer() {
  sequenceSteps = [];
  revealedCount = 0;
  activeSequenceIdx = -1;
  showError('');
  renderSequenceChips();
}

function renderSequenceChips() {
  if (!sequenceSteps.length) {
    el.seqPanel.classList.add('hidden');
    return;
  }
  el.seqPanel.classList.remove('hidden');
  el.seqChips.innerHTML = '';
  const visibleCount = revealedCount > 0 ? revealedCount : sequenceSteps.length;

  // Check for reasoning segments
  const { hasReasoning, thinkSteps, answerSteps, thinkAvgEntropy, answerAvgEntropy } = splitReasoningSteps(sequenceSteps.slice(0, visibleCount));

  if (hasReasoning) {
    renderReasoningAwareSequence(thinkSteps, answerSteps, thinkAvgEntropy, answerAvgEntropy);
  } else {
    renderPlainSequence();
  }

  function renderPlainSequence() {
    sequenceSteps.slice(0, visibleCount).forEach((step, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `seq-chip${idx === activeSequenceIdx ? ' active' : ''}`;

      if (seqViewMode === 'bpe') {
        // BPE mode: alternating tints and explicit markers
        btn.classList.add(idx % 2 === 0 ? 'bpe-even' : 'bpe-odd');
        const token = step.token || '';
        const byteInfo = formatBytesHex(token, step.bytes);
        if (byteInfo.isMultiByte) {
          btn.classList.add('bpe-multibyte');
        }
        btn.textContent = formatToken(token);
        btn.title = `Step #${idx + 1}: ${byteInfo.charCount} chars, ${byteInfo.byteCount} bytes (${byteInfo.hex})`;
      } else if (seqViewMode === 'heatmap') {
        // Heatmap mode: color by entropy/surprisal
        const comp = computeSamplingComparison(step.topLogprobs || [], state.sampling);
        const tokenIdx = comp.tokens.findIndex(t => t.token === step.token);
        const match = tokenIdx >= 0 ? comp.tokens[tokenIdx] : null;
        const surp = match?.surprisal ?? (match?.prob != null ? computeSurprisal(match.prob) : Infinity);

        // Map surprisal to entropy level
        let entropyLevel = 'low';
        if (surp > 2.0) entropyLevel = 'high';
        else if (surp > 1.0) entropyLevel = 'mid';

        btn.classList.add('heatmap');
        btn.setAttribute('data-entropy', entropyLevel);
        btn.textContent = formatToken(step.token);
        const hVal = comp.baseEntropy.toFixed(2);
        const pplVal = comp.basePerplexity.toFixed(2);
        const surpStr = isFinite(surp) ? surp.toFixed(2) : '∞';
        btn.title = `Step #${idx + 1}: H ${hVal} bit, PPL ${pplVal}, surprisal ${surpStr} bit`;
      } else {
        // Plain mode: existing rendering
        btn.textContent = formatToken(step.token);
        btn.title = `Step #${idx + 1}: click to inspect A vs B distribution`;
      }

      btn.addEventListener('click', () => {
        activeSequenceIdx = idx;
        lastTopLogprobs = step.topLogprobs || [];
        renderSequenceChips();
        renderComparison();
      });

      // Wrap chip in container with fork button
      const wrapper = document.createElement('div');
      wrapper.className = 'sequence-chip-wrapper';
      wrapper.appendChild(btn);

      const forkBtn = document.createElement('button');
      forkBtn.type = 'button';
      forkBtn.className = 'seq-fork-btn';
      forkBtn.textContent = '⎇';
      forkBtn.title = 'Fork from this token';
      forkBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleForkFromToken(step.token);
      });
      wrapper.appendChild(forkBtn);

      el.seqChips.appendChild(wrapper);
    });
  }

  function renderReasoningAwareSequence(thinkSteps, answerSteps, thinkAvgEntropy, answerAvgEntropy) {
    // Create Think section (collapsible)
    if (thinkSteps.length > 0) {
      const thinkSection = document.createElement('div');
      thinkSection.className = 'sequence-reasoning-section';

      const thinkHeader = document.createElement('div');
      thinkHeader.className = 'sequence-reasoning-header';

      const thinkToggle = document.createElement('button');
      thinkToggle.type = 'button';
      thinkToggle.className = 'sequence-reasoning-toggle';
      thinkToggle.textContent = '▼ Think';

      const avgThinkEntropy = typeof thinkAvgEntropy === 'number' ? thinkAvgEntropy.toFixed(2) : '—';
      const thinkBadge = document.createElement('span');
      thinkBadge.className = 'sequence-entropy-badge';
      thinkBadge.textContent = `H ${avgThinkEntropy}`;

      thinkHeader.appendChild(thinkToggle);
      thinkHeader.appendChild(thinkBadge);
      thinkSection.appendChild(thinkHeader);

      const thinkContent = document.createElement('div');
      thinkContent.className = 'sequence-reasoning-content';

      thinkSteps.forEach((step, stepIdx) => {
        const globalIdx = step.stepIndex ?? stepIdx;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `seq-chip reasoning${globalIdx === activeSequenceIdx ? ' active' : ''}`;

        if (seqViewMode === 'bpe') {
          btn.classList.add(globalIdx % 2 === 0 ? 'bpe-even' : 'bpe-odd');
          const token = step.token || '';
          const byteInfo = formatBytesHex(token, step.bytes);
          if (byteInfo.isMultiByte) {
            btn.classList.add('bpe-multibyte');
          }
          btn.textContent = formatToken(token);
          btn.title = `Think #${stepIdx + 1}: ${byteInfo.charCount} chars, ${byteInfo.byteCount} bytes (${byteInfo.hex})`;
        } else if (seqViewMode === 'heatmap') {
          const comp = computeSamplingComparison(step.topLogprobs || [], state.sampling);
          const tokenIdx = comp.tokens.findIndex(t => t.token === step.token);
          const match = tokenIdx >= 0 ? comp.tokens[tokenIdx] : null;
          const surp = match?.surprisal ?? (match?.prob != null ? computeSurprisal(match.prob) : Infinity);

          let entropyLevel = 'low';
          if (surp > 2.0) entropyLevel = 'high';
          else if (surp > 1.0) entropyLevel = 'mid';

          btn.classList.add('heatmap');
          btn.setAttribute('data-entropy', entropyLevel);
          btn.textContent = formatToken(step.token);
          const hVal = comp.baseEntropy.toFixed(2);
          const surpStr = isFinite(surp) ? surp.toFixed(2) : '∞';
          btn.title = `Think #${stepIdx + 1}: H ${hVal} bit, surprisal ${surpStr} bit`;
        } else {
          btn.textContent = formatToken(step.token);
          btn.title = `Think #${stepIdx + 1}: click to inspect`;
        }

        btn.addEventListener('click', () => {
          activeSequenceIdx = globalIdx;
          lastTopLogprobs = step.topLogprobs || [];
          renderSequenceChips();
          renderComparison();
        });

        const wrapper = document.createElement('div');
        wrapper.className = 'sequence-chip-wrapper';
        wrapper.appendChild(btn);

        // Add truncate button for active think chip
        if (globalIdx === activeSequenceIdx) {
          const truncateBtn = document.createElement('button');
          truncateBtn.type = 'button';
          truncateBtn.className = 'seq-truncate-btn';
          truncateBtn.textContent = 'Truncate here & inspect';
          truncateBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleTruncateAndInspect(thinkSteps, stepIdx + 1);
          });
          wrapper.appendChild(truncateBtn);
        }

        thinkContent.appendChild(wrapper);
      });

      thinkSection.appendChild(thinkContent);
      el.seqChips.appendChild(thinkSection);

      // Toggle behavior
      let thinkExpanded = true;
      thinkToggle.addEventListener('click', () => {
        thinkExpanded = !thinkExpanded;
        thinkContent.classList.toggle('hidden', !thinkExpanded);
        thinkToggle.textContent = thinkExpanded ? '▼ Think' : '▶ Think';
      });
    }

    // Create Answer section
    if (answerSteps.length > 0) {
      const answerSection = document.createElement('div');
      answerSection.className = 'sequence-reasoning-section answer';

      const answerHeader = document.createElement('div');
      answerHeader.className = 'sequence-reasoning-header';

      const answerTitle = document.createElement('span');
      answerTitle.className = 'sequence-reasoning-title';
      answerTitle.textContent = 'Answer';

      const avgAnswerEntropy = typeof answerAvgEntropy === 'number' ? answerAvgEntropy.toFixed(2) : '—';
      const answerBadge = document.createElement('span');
      answerBadge.className = 'sequence-entropy-badge';
      answerBadge.textContent = `H ${avgAnswerEntropy}`;

      answerHeader.appendChild(answerTitle);
      answerHeader.appendChild(answerBadge);
      answerSection.appendChild(answerHeader);

      const answerContent = document.createElement('div');
      answerContent.className = 'sequence-reasoning-content';

      answerSteps.forEach((step, stepIdx) => {
        const globalIdx = step.stepIndex ?? stepIdx;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = `seq-chip${globalIdx === activeSequenceIdx ? ' active' : ''}`;

        if (seqViewMode === 'bpe') {
          btn.classList.add(globalIdx % 2 === 0 ? 'bpe-even' : 'bpe-odd');
          const token = step.token || '';
          const byteInfo = formatBytesHex(token, step.bytes);
          if (byteInfo.isMultiByte) {
            btn.classList.add('bpe-multibyte');
          }
          btn.textContent = formatToken(token);
          btn.title = `Answer #${stepIdx + 1}: ${byteInfo.charCount} chars, ${byteInfo.byteCount} bytes (${byteInfo.hex})`;
        } else if (seqViewMode === 'heatmap') {
          const comp = computeSamplingComparison(step.topLogprobs || [], state.sampling);
          const tokenIdx = comp.tokens.findIndex(t => t.token === step.token);
          const match = tokenIdx >= 0 ? comp.tokens[tokenIdx] : null;
          const surp = match?.surprisal ?? (match?.prob != null ? computeSurprisal(match.prob) : Infinity);

          let entropyLevel = 'low';
          if (surp > 2.0) entropyLevel = 'high';
          else if (surp > 1.0) entropyLevel = 'mid';

          btn.classList.add('heatmap');
          btn.setAttribute('data-entropy', entropyLevel);
          btn.textContent = formatToken(step.token);
          const hVal = comp.baseEntropy.toFixed(2);
          const surpStr = isFinite(surp) ? surp.toFixed(2) : '∞';
          btn.title = `Answer #${stepIdx + 1}: H ${hVal} bit, surprisal ${surpStr} bit`;
        } else {
          btn.textContent = formatToken(step.token);
          btn.title = `Answer #${stepIdx + 1}: click to inspect A vs B distribution`;
        }

        btn.addEventListener('click', () => {
          activeSequenceIdx = globalIdx;
          lastTopLogprobs = step.topLogprobs || [];
          renderSequenceChips();
          renderComparison();
        });

        const wrapper = document.createElement('div');
        wrapper.className = 'sequence-chip-wrapper';
        wrapper.appendChild(btn);

        const forkBtn = document.createElement('button');
        forkBtn.type = 'button';
        forkBtn.className = 'seq-fork-btn';
        forkBtn.textContent = '⎇';
        forkBtn.title = 'Fork from this token';
        forkBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          handleForkFromToken(step.token);
        });
        wrapper.appendChild(forkBtn);

        answerContent.appendChild(wrapper);
      });

      answerSection.appendChild(answerContent);
      el.seqChips.appendChild(answerSection);
    }
  }
}

function applyProfile(profileId, resetModel = true) {
  if (!serverConfig?.profiles?.[profileId]) return;
  resetLogprobsCapabilities();
  activeProfileId = profileId;
  const p = serverConfig.profiles[profileId];
  activeProfile = {
    assistant_prefill: Boolean(p.assistant_prefill),
    raw_completions: Boolean(p.raw_completions),
    extra_body: p.extra_body || null
  };
  state.connection.baseUrl = p.base_url || state.connection.baseUrl;
  if (p.use_proxy !== undefined) state.connection.useProxy = Boolean(p.use_proxy);
  if (resetModel) state.connection.model = p.default_model || '';
  hasValidModel = false;
  el.profileSelect.value = profileId;
  syncControlsFromState();
  updateModeHintAndOptions();
  persist();
  fetch('/api/config/active-profile', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ active_profile: profileId })
  }).catch(() => {});
}

async function initServerConfig() {
  serverConfig = await fetchConfig();
  if (!serverConfig || !serverConfig.profiles) {
    updateModeHintAndOptions();
    return;
  }
  el.profileSelect.innerHTML = '';
  Object.entries(serverConfig.profiles).forEach(([id, prof]) => {
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = prof.label || id;
    el.profileSelect.appendChild(opt);
  });

  const savedRaw = loadState();
  const savedUrl = (savedRaw?.connection?.baseUrl || '').replace(/\/+$/, '');
  const matchedByUrl = savedUrl
    ? Object.keys(serverConfig.profiles).find(
        (id) => (serverConfig.profiles[id].base_url || '').replace(/\/+$/, '') === savedUrl
      )
    : null;
  const initialId = matchedByUrl
    || (serverConfig.profiles[activeProfileId]
      ? activeProfileId
      : (serverConfig.active_profile || Object.keys(serverConfig.profiles)[0]));

  if (initialId) {
    // Apply profile capabilities; only overwrite connection URL if no saved URL existed
    const hasSavedUrl = Boolean(savedRaw?.connection?.baseUrl);
    activeProfileId = initialId;
    const p = serverConfig.profiles[initialId];
    activeProfile = {
      assistant_prefill: Boolean(p.assistant_prefill),
      raw_completions: Boolean(p.raw_completions),
      extra_body: p.extra_body || null
    };
    if (!hasSavedUrl) {
      state.connection.baseUrl = p.base_url || state.connection.baseUrl;
      if (p.default_model) state.connection.model = p.default_model;
      if (p.use_proxy !== undefined) state.connection.useProxy = Boolean(p.use_proxy);
      if (serverConfig.defaults) {
        const d = serverConfig.defaults;
        if (d.top_logprobs) state.connection.topLogprobs = d.top_logprobs;
        if (d.temperature !== undefined) state.sampling.temperature = d.temperature;
        if (d.min_p_a !== undefined) state.sampling.minPA = d.min_p_a;
        if (d.min_p_b !== undefined) state.sampling.minPB = d.min_p_b;
        if (d.continuations) state.continuations.count = d.continuations;
        if (d.max_new_tokens) state.continuations.maxNewTokens = d.max_new_tokens;
      }
    }
    el.profileSelect.value = initialId;
  }
  syncControlsFromState();
  updateModeHintAndOptions();
}

function syncControlsFromState() {
  el.baseUrl.value = state.connection.baseUrl;
  el.apiKey.value = state.connection.apiKey;
  el.topLogprobs.value = String(state.connection.topLogprobs);
  el.useProxy.checked = Boolean(state.connection.useProxy);
  updateHeaderPill();

  el.inputMode.value = state.input.mode;
  updateModeHintAndOptions();
  el.userPrompt.value = state.input.userPrompt;
  el.assistantReply.value = state.input.assistantReply;

  el.tempSlider.value = String(Math.min(3, state.sampling.temperature));
  el.tempInput.value = String(state.sampling.temperature);
  el.toppSlider.value = String(state.sampling.topP ?? 1.0);
  el.toppInput.value = String(state.sampling.topP ?? 1.0);
  el.minpaSlider.value = String(state.sampling.minPA);
  el.minpaInput.value = String(state.sampling.minPA);
  el.minpbSlider.value = String(state.sampling.minPB);
  el.minpbInput.value = String(state.sampling.minPB);

  el.contCount.value = String(state.continuations.count);
  el.contMaxTokens.value = String(state.continuations.maxNewTokens);
  el.thinkingModeToggle.querySelectorAll('button').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.thinking === (state.sampling.thinking || 'default'));
  });
  el.excludeThinkingMax.checked = state.continuations.excludeThinkingFromMaxTokens !== false;
  el.tokenSearch.value = state.filter.query;
  el.tokenFilter.value = state.filter.view;
}

function renderRatioPill(pillEl, result, fetchedCount, capturedMass, tempTailUncertain, totalClass) {
  pillEl.innerHTML = '';
  if (!fetchedCount) {
    pillEl.classList.add('hidden');
    return;
  }
  pillEl.classList.remove('hidden');
  const { keptCount, truncatedByTopN, topPOutOfRange, isApproximate } = result;
  const numSpan = document.createElement('span');
  numSpan.className = (truncatedByTopN || topPOutOfRange) ? 'ratio-warn' : 'ratio-ok';
  numSpan.textContent = (truncatedByTopN || topPOutOfRange) ? `${keptCount}+` : String(keptCount);

  const sep = document.createTextNode(' / ');

  const totSpan = document.createElement('span');
  totSpan.className = totalClass;
  totSpan.textContent = modelVocabSize ? modelVocabSize.toLocaleString() : `top-${fetchedCount}`;

  pillEl.append(numSpan, sep, totSpan);

  const reasons = [];
  if (topPOutOfRange) {
    reasons.push(`requested top-p (${state.sampling.topP}) exceeds T=1 observed coverage (${fmtPct(capturedMass)})`);
  }
  if (truncatedByTopN) {
    reasons.push(`min-p cutoff falls beyond the top-${fetchedCount} returned candidates`);
  }
  if (tempTailUncertain) {
    reasons.push(`T > 1 increases unobserved tail mass (${fmtPct(1 - capturedMass)} missing at T=1); bars are re-normalized over the observed slice only`);
  }

  if (isApproximate) {
    const tip = `Approximate recalculation: ${reasons.join('; ')}. Increase Top logprobs (50–100+ on llama.cpp / vLLM) for higher accuracy.`;
    const badge = document.createElement('span');
    badge.className = 'approx-pill approx-pill-right';
    badge.tabIndex = 0;
    badge.textContent = topPOutOfRange ? 'top-p > cov' : '≈ slice';
    badge.dataset.tip = tip;
    badge.setAttribute('aria-label', tip);
    pillEl.appendChild(badge);
    pillEl.removeAttribute('title');
  } else {
    pillEl.title = `${keptCount} kept out of ${fetchedCount} inspected tokens${modelVocabSize ? ` (${modelVocabSize.toLocaleString()} vocab)` : ''}.`;
  }
}

function renderComparison() {
  if (logprobsUnsupported) {
    setLogprobsUnavailable(true);
  }
  const comparisonSampling = empiricalMeta
    ? { ...state.sampling, temperature: 1.0 }
    : state.sampling;
  lastComparison = computeSamplingComparison(lastTopLogprobs, comparisonSampling);
  const { tokens, capturedMass, topPOutOfRange, tempTailUncertain, resultsA, resultsB } = lastComparison;

  // Card A
  el.cardAMinP.textContent = `min-p ${state.sampling.minPA}`;
  el.cardAKept.textContent = `${resultsA.keptCount}${(resultsA.truncatedByTopN || resultsA.topPOutOfRange) ? '+' : ''} kept`;
  el.cardABar.style.width = `${Math.max(0, Math.min(100, (1 - resultsA.removedMass) * 100)).toFixed(1)}%`;
  el.cardAMeta.textContent = `${fmtPct(resultsA.removedMass)} probability removed · ${fmtPct(resultsA.cutoffProb)} cutoff`;
  renderRatioPill(el.cardATrunc, resultsA, tokens.length, capturedMass, tempTailUncertain, 'ratio-total-a');

  // Card B
  el.cardBMinP.textContent = `min-p ${state.sampling.minPB}`;
  el.cardBKept.textContent = `${resultsB.keptCount}${(resultsB.truncatedByTopN || resultsB.topPOutOfRange) ? '+' : ''} kept`;
  el.cardBBar.style.width = `${Math.max(0, Math.min(100, (1 - resultsB.removedMass) * 100)).toFixed(1)}%`;
  el.cardBMeta.textContent = `${fmtPct(resultsB.removedMass)} probability removed · ${fmtPct(resultsB.cutoffProb)} cutoff`;
  renderRatioPill(el.cardBTrunc, resultsB, tokens.length, capturedMass, tempTailUncertain, 'ratio-total-b');

  el.massSummary.textContent = '';
  const massPrefix = empiricalMeta && tokens.length > 0
    ? `Empirical estimate (${empiricalMeta.sampleCount} draws, T=${empiricalMeta.temperature}) · ${tokens.length} unique tokens`
    : `Top ${tokens.length} tokens · ${fmtPct(capturedMass)} mass captured (T=1 base)`;
  el.massSummary.appendChild(document.createTextNode(massPrefix));

  // Add entropy and perplexity to mass summary and comparison cards when tokens are present
  if (tokens.length > 0) {
    const entropySymbol = lastComparison.entropyIsLowerBound ? '≈' : '=';
    el.massSummary.appendChild(document.createTextNode(` · H ${entropySymbol} ${lastComparison.baseEntropy.toFixed(2)} bit (PPL ${lastComparison.basePerplexity.toFixed(2)})`));
    const tipText = lastComparison.entropyIsLowerBound
      ? `H = Shannon entropy (lower bound over top-${tokens.length} tokens; ${fmtPct(lastComparison.tailMass)} tail mass not in top-K). PPL = 2^H (effective number of plausible choices).`
      : 'H = Shannon entropy in bits. PPL = 2^H (effective number of plausible choices at this step).';
    const infoTip = document.createElement('span');
    infoTip.className = 'info-tip';
    infoTip.tabIndex = 0;
    infoTip.textContent = '?';
    infoTip.setAttribute('aria-label', tipText);
    infoTip.dataset.tip = tipText;
    el.massSummary.appendChild(infoTip);

    if (empiricalMeta) {
      const empiricalTag = document.createElement('span');
      empiricalTag.className = 'empirical-tag';
      empiricalTag.textContent = '≈ empirical';
      el.massSummary.appendChild(empiricalTag);
    }

    if (topPOutOfRange || tempTailUncertain) {
      const approxTip = 'OpenAI-compatible APIs return a truncated top-K list. With T > 1 or top-p above captured T=1 mass, After A / After B are re-normalized over the observed slice only. Raise Top logprobs in Inference Server for fuller coverage.';
      const approxTag = document.createElement('span');
      approxTag.className = 'approx-pill';
      approxTag.tabIndex = 0;
      approxTag.textContent = topPOutOfRange ? '≈ top-p exceeds coverage' : '≈ observed slice (T>1)';
      approxTag.dataset.tip = approxTip;
      approxTag.setAttribute('aria-label', approxTip);
      el.massSummary.appendChild(approxTag);
    }

    const aMetrics = lastComparison.resultsA;
    const bMetrics = lastComparison.resultsB;
    el.cardAMeta.textContent += ` · PPL ${aMetrics.perplexity.toFixed(2)} (H ${aMetrics.entropy.toFixed(2)}b)`;
    el.cardBMeta.textContent += ` · PPL ${bMetrics.perplexity.toFixed(2)} (H ${bMetrics.entropy.toFixed(2)}b)`;
  }

  const maxLoad = activeProfile.raw_completions ? 100 : 20;
  const canLoadMore = !logprobsUnsupported && !empiricalMeta && tokens.length > 0 && state.connection.topLogprobs < maxLoad;
  el.loadMoreWrap.classList.toggle('hidden', !canLoadMore);
  if (canLoadMore) {
    const nextCount = Math.min(maxLoad, state.connection.topLogprobs + 20);
    el.loadMoreTokens.textContent = `Load more (${state.connection.topLogprobs} → ${nextCount})`;
  }

  renderTable(tokens, resultsA.cutoffIndex, resultsB.cutoffIndex);
  if (el.distChartPanel && !el.distChartPanel.classList.contains('hidden')) {
    renderDistributionChart();
  }
}

function createCutoffRow(label, cls) {
  const tr = document.createElement('tr');
  tr.className = 'cutoff-row';
  const td = document.createElement('td');
  td.colSpan = 7;
  const div = document.createElement('div');
  div.className = `cutoff-line ${cls}`;
  div.textContent = label;
  td.appendChild(div);
  tr.appendChild(td);
  return tr;
}

function renderTable(allTokens, cutoffIndexA, cutoffIndexB) {
  el.tokenTbody.innerHTML = '';

  if (!allTokens.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'empty-cell';
    td.textContent = state.connection.model
      ? 'No tokens available yet.'
      : 'Configure your inference server in the top-right pill to inspect tokens.';
    tr.appendChild(td);
    el.tokenTbody.appendChild(tr);
    return;
  }

  const showDividers = state.filter.view === 'all' && !state.filter.query.trim();
  const visible = filterTokens(allTokens, state.filter);

  if (!visible.length) {
    const tr = document.createElement('tr');
    const td = document.createElement('td');
    td.colSpan = 7;
    td.className = 'empty-cell';
    td.textContent = 'No tokens match the current filter.';
    tr.appendChild(td);
    el.tokenTbody.appendChild(tr);
    return;
  }

  visible.forEach((tok) => {
    const origIdx = allTokens.indexOf(tok);

    if (showDividers) {
      if (cutoffIndexA === origIdx && cutoffIndexB === origIdx) {
        el.tokenTbody.appendChild(createCutoffRow('A & B cutoff', 'cutoff-a'));
      } else {
        if (cutoffIndexA === origIdx) {
          el.tokenTbody.appendChild(createCutoffRow('A cutoff', 'cutoff-a'));
        }
        if (cutoffIndexB === origIdx) {
          el.tokenTbody.appendChild(createCutoffRow('B cutoff', 'cutoff-b'));
        }
      }
    }

    const tr = document.createElement('tr');
    tr.className = 'token-row';
    if (tok.afterA === null && tok.afterB === null) {
      tr.classList.add('cut-both');
    } else if (tok.afterA === null && tok.afterB !== null) {
      tr.classList.add('only-b');
    }
    tr.title = 'Click to append this token to Assistant reply';
    tr.addEventListener('click', () => handleAppendToken(tok.token));

    const tdRank = document.createElement('td');
    tdRank.className = 'col-rank';
    tdRank.textContent = String(origIdx + 1);

    const tdTok = document.createElement('td');
    tdTok.className = 'col-token';
    tdTok.textContent = formatToken(tok.token);

    const tdProb = document.createElement('td');
    tdProb.className = 'prob-cell';
    const barBg = document.createElement('div');
    barBg.className = 'prob-bar-bg';
    const barFill = document.createElement('div');
    barFill.className = 'prob-bar-fill';
    barFill.style.width = `${Math.max(0, Math.min(100, tok.prob * 100)).toFixed(1)}%`;
    const barText = document.createElement('span');
    barText.className = 'prob-bar-text';
    barText.textContent = fmtPct(tok.prob);
    barBg.appendChild(barFill);
    barBg.appendChild(barText);
    tdProb.appendChild(barBg);

    const tdRel = document.createElement('td');
    tdRel.className = 'val-rel';
    tdRel.textContent = fmtPct(tok.relative);

    const tdA = document.createElement('td');
    if (tok.afterA === null) {
      tdA.className = 'val-cut';
      tdA.textContent = '—';
    } else {
      tdA.className = 'val-a';
      tdA.textContent = fmtPct(tok.afterA);
    }

    const tdB = document.createElement('td');
    if (tok.afterB === null) {
      tdB.className = 'val-cut';
      tdB.textContent = '—';
    } else {
      tdB.className = 'val-b';
      tdB.textContent = fmtPct(tok.afterB);
    }

    tr.append(tdRank, tdTok, tdProb, tdRel, tdA, tdB);

    // Add fork button to token row
    const tdFork = document.createElement('td');
    tdFork.className = 'col-fork';
    const forkBtn = document.createElement('button');
    forkBtn.type = 'button';
    forkBtn.className = 'table-fork-btn';
    forkBtn.textContent = '⎇';
    forkBtn.title = 'Fork from this token';
    forkBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      handleForkFromToken(tok.token);
    });
    tdFork.appendChild(forkBtn);
    tr.appendChild(tdFork);

    el.tokenTbody.appendChild(tr);
  });
}

async function runInspect() {
  if (!state.connection.model) {
    setLiveStatus('error', 'No model selected');
    return false;
  }

  if (logprobsUnsupported) {
    if (el.empiricalAuto?.checked !== false) {
      return runEmpiricalEstimate();
    }
    setLiveStatus('idle', 'No logprobs');
    return false;
  }

  if (inspectAbortController) {
    inspectAbortController.abort();
  }
  inspectAbortController = new AbortController();

  setLiveStatus('loading', 'Inspecting...');
  showError('');

  try {
    const res = await inspectNextToken(
      state.connection,
      {
        mode: state.input.mode,
        model: state.connection.model,
        userPrompt: state.input.userPrompt,
        assistantReply: state.input.assistantReply,
        topLogprobs: state.connection.topLogprobs,
        thinking: state.sampling.thinking || 'default',
        extraBody: activeProfile.extra_body
      },
      inspectAbortController.signal
    );

    lastTopLogprobs = res.topLogprobs || [];
    if (logprobsUnsupported) setLogprobsUnavailable(false);
    empiricalMeta = null;
    renderComparison();

    const promptToks = res.usage?.prompt_tokens;
    if (promptToks != null) {
      el.tokenUsageSummary.textContent = modelContextLength
        ? `· ${promptToks.toLocaleString()} / ${modelContextLength.toLocaleString()} tokens`
        : `· ${promptToks.toLocaleString()} tokens`;
    }
    el.modelInputJson.textContent = JSON.stringify(res.requestPayload, null, 2);

    const ms = Math.round(res.elapsedMs || 0);
    setLiveStatus('live', `Live · ${ms} ms`);
    return true;
  } catch (err) {
    if (err.name === 'AbortError') return false;
    if (isLogprobsUnsupportedError(err)) {
      setLogprobsUnavailable(true, err.message);
      lastTopLogprobs = [];
      empiricalMeta = null;
      renderComparison();
      showError('');
      if (el.empiricalAuto?.checked !== false) {
        return runEmpiricalEstimate();
      }
      setLiveStatus('idle', 'No logprobs');
      return false;
    }
    setLiveStatus('error', 'Error');
    showError(err.message);
    return false;
  }
}

function scheduleInspect(delayMs = 300) {
  clearTimeout(inspectDebounceTimer);
  const effectiveDelay = logprobsUnsupported ? Math.max(delayMs, 800) : delayMs;
  inspectDebounceTimer = setTimeout(() => {
    runInspect();
  }, effectiveDelay);
}

function handleAppendToken(token) {
  state = appendToken(state, token);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  runInspect();
}

async function handleSampleFromVariant(variant) {
  const key = variant === 'B' ? 'afterB' : 'afterA';
  if (!lastComparison || !lastComparison.tokens.length) {
    if (logprobsUnsupported) {
      showError('Run Estimate first to sample a random token empirically.', true);
      return false;
    }
    const ok = await runInspect();
    if (!ok || !lastComparison?.tokens.length) return false;
  }
  const picked = sampleToken(lastComparison.tokens, key);
  if (!picked) return false;
  state = appendToken(state, picked.token);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  return runInspect();
}

async function handleFillBranch(variant) {
  if (fillAbortController) {
    const wasSame = activeFillVariant === variant;
    fillAbortController.abort();
    if (wasSame) return;
  }
  if (!state.connection.model) {
    showError('Select a model first.');
    return;
  }

  const controller = new AbortController();
  fillAbortController = controller;
  activeFillVariant = variant;

  const activeBtn = variant === 'B' ? el.fillB : el.fillA;
  const otherBtn = variant === 'B' ? el.fillA : el.fillB;
  if (activeBtn) activeBtn.textContent = '■ Stop';
  if (otherBtn) otherBtn.disabled = true;
  if (el.sampleA) el.sampleA.disabled = true;
  if (el.sampleB) el.sampleB.disabled = true;
  showError('');

  try {
    // Live token-by-token DwarfStar loop when engine supports prefill + logprobs
    if (activeProfile.assistant_prefill && !logprobsUnsupported) {
      const maxSteps = 40;
      for (let i = 0; i < maxSteps && !controller.signal.aborted; i++) {
        setLiveStatus('loading', `Filling (${variant}) · ${i + 1}/${maxSteps}`);
        const ok = await handleSampleFromVariant(variant);
        el.assistantReply.scrollTop = el.assistantReply.scrollHeight;
        renderBranchBar();
        if (!ok || controller.signal.aborted || logprobsUnsupported) break;
      }
      if (controller.signal.aborted) {
        persist();
        renderBranchBar();
        setLiveStatus('idle', 'Stopped');
      }
      return;
    }

    // Streaming fallback for engines without prefill or without logprobs (e.g. Strata)
    const minP = variant === 'B' ? state.sampling.minPB : state.sampling.minPA;
    const maxTokens = state.continuations.maxNewTokens;
    const excludeThinking = state.continuations.excludeThinkingFromMaxTokens !== false
      && (state.sampling.thinking || 'default') !== 'off';
    const effectivePrefix = activeProfile.assistant_prefill ? state.input.assistantReply : '';

    setLiveStatus('loading', `Filling branch (${variant})...`);
    let appended = 0;
    await streamContinuation(
      state.connection,
      {
        mode: state.input.mode,
        model: state.connection.model,
        userPrompt: state.input.userPrompt,
        assistantReply: effectivePrefix,
        thinking: state.sampling.thinking || 'default',
        extraBody: activeProfile.extra_body
      },
      {
        temperature: state.sampling.temperature,
        topP: state.sampling.topP ?? 1.0,
        minP,
        maxTokens,
        topLogprobs: 0,
        excludeThinkingFromMaxTokens: excludeThinking
      },
      (delta, _logprobEntry, isReasoning = false) => {
        if (isReasoning || !delta) return;
        appended += 1;
        state = appendToken(state, delta);
        el.assistantReply.value = state.input.assistantReply;
        el.assistantReply.scrollTop = el.assistantReply.scrollHeight;
      },
      controller.signal
    );
    persist();
    renderBranchBar();
    if (appended === 0) {
      setLiveStatus('idle', 'No answer tokens');
    } else {
      await runInspect();
    }
  } catch (err) {
    if (err.name === 'AbortError') {
      persist();
      renderBranchBar();
      setLiveStatus('idle', 'Stopped');
    } else {
      setLiveStatus('error', 'Error');
      showError(err.message);
    }
  } finally {
    if (fillAbortController === controller) {
      fillAbortController = null;
      activeFillVariant = null;
      if (el.fillA) {
        el.fillA.textContent = '▶ Fill branch';
        el.fillA.disabled = false;
      }
      if (el.fillB) {
        el.fillB.textContent = '▶ Fill branch';
        el.fillB.disabled = false;
      }
      if (el.sampleA) el.sampleA.disabled = false;
      if (el.sampleB) el.sampleB.disabled = false;
    }
  }
}

function setModelSelectPlaceholder(text) {
  el.modelSelect.innerHTML = '';
  const opt = document.createElement('option');
  opt.value = '';
  opt.textContent = text;
  el.modelSelect.appendChild(opt);
  el.modelSelect.value = '';
  el.modelSelect.disabled = true;
}

function hasValidConnectionSelection() {
  const currentUrl = (el.baseUrl.value || '').trim().replace(/\/+$/, '');
  return Boolean(hasValidModel && currentUrl && el.modelSelect.value && currentUrl === lastLoadedModelsUrl);
}

function updateSettingsUIState() {
  const popoverOpen = !el.settingsPopover.classList.contains('hidden');
  el.settingsBackdrop?.classList.toggle('hidden', !(isCheckingModels && popoverOpen));
  el.refreshModels.disabled = isCheckingModels;
  el.refreshModels.textContent = isCheckingModels ? 'Loading...' : 'Refresh';
  el.settingsClose.disabled = isCheckingModels;
  el.settingsApply.disabled = isCheckingModels || !hasValidConnectionSelection();
}

async function loadModelsList(autoInspect = false) {
  if (modelsAbortController) {
    modelsAbortController.abort();
  }
  if (inspectAbortController) {
    inspectAbortController.abort();
  }
  const controller = new AbortController();
  modelsAbortController = controller;
  let timedOut = false;
  const timeoutId = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, 5000);

  resetLogprobsCapabilities();
  hasValidModel = false;
  isCheckingModels = true;
  setModelSelectPlaceholder('Loading models...');
  el.settingsStatus.className = 'settings-status';
  el.settingsStatus.textContent = 'Checking endpoint and loading models...';
  updateSettingsUIState();

  try {
    const models = await fetchModels(state.connection, controller.signal);
    if (controller.signal.aborted || modelsAbortController !== controller) return false;

    lastLoadedModelsUrl = (state.connection.baseUrl || '').replace(/\/+$/, '');
    el.modelSelect.innerHTML = '';
    if (!models.length) {
      setModelSelectPlaceholder('No models available');
      state.connection.model = '';
      hasValidModel = false;
      updateHeaderPill();
      el.settingsStatus.className = 'settings-status error';
      el.settingsStatus.textContent = 'Connected, but /models returned an empty list.';
      return false;
    }

    models.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.id;
      el.modelSelect.appendChild(opt);
    });
    el.modelSelect.disabled = false;

    const found = models.find((m) => m.id === state.connection.model) || models[0];
    state.connection.model = found.id;
    hasValidModel = true;
    modelContextLength = found.context_length || found.meta?.n_ctx || found.limit?.context || null;
    modelVocabSize = found.meta?.n_vocab || null;
    el.modelSelect.value = found.id;
    updateHeaderPill();
    showError('');
    el.settingsStatus.className = 'settings-status';
    el.settingsStatus.textContent = `Loaded ${models.length} model(s).`;
    persist();

    if (autoInspect) {
      runInspect();
    } else {
      setLiveStatus('idle', 'Ready');
    }
    return true;
  } catch (err) {
    if (modelsAbortController !== controller) return false;
    if (err.name === 'AbortError' && !timedOut) return false;
    setModelSelectPlaceholder('No models available');
    state.connection.model = '';
    hasValidModel = false;
    updateHeaderPill();
    el.settingsStatus.className = 'settings-status error';
    el.settingsStatus.textContent = timedOut
      ? 'Failed to load models: endpoint did not respond within 5s.'
      : `Failed to load models: ${err.message}`;
    if (autoInspect) {
      el.headerModelName.textContent = 'Disconnected';
      setLiveStatus('error', 'Disconnected');
    }
    return false;
  } finally {
    clearTimeout(timeoutId);
    if (modelsAbortController === controller) {
      isCheckingModels = false;
      modelsAbortController = null;
      updateSettingsUIState();
    }
  }
}

function hideTokenPopover() {
  el.tokenPopover.classList.add('hidden');
}

function showTokenPopover(target, info) {
  const { token, rank, prob, relative, afterA, afterB, cutByA, bytes, surprisal } = info;
  el.tokenPopover.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'token-popover-head';
  const tokName = document.createElement('span');
  tokName.textContent = formatToken(token);
  head.appendChild(tokName);
  if (cutByA) {
    const badge = document.createElement('span');
    badge.className = 'token-popover-badge';
    badge.textContent = 'below A cutoff';
    head.appendChild(badge);
  }

  const grid = document.createElement('div');
  grid.className = 'token-popover-grid';
  const addRow = (k, v) => {
    const ks = document.createElement('span');
    ks.textContent = k;
    const vs = document.createElement('span');
    vs.textContent = v;
    grid.append(ks, vs);
  };
  addRow('Rank', rank != null ? `#${rank}` : '—');
  addRow('Probability', prob != null ? fmtPct(prob) : '—');
  addRow('Relative', relative != null ? fmtPct(relative) : '—');
  addRow('After A', afterA != null ? fmtPct(afterA) : '— (cut)');
  addRow('After B', afterB != null ? fmtPct(afterB) : '—');

  // Add surprisal if available
  const surp = surprisal != null ? surprisal : (prob != null ? computeSurprisal(prob) : null);
  if (surp != null && isFinite(surp)) {
    addRow('Surprisal', `${surp.toFixed(2)} bit`);
  }

  // Add UTF-8 byte info
  const byteInfo = formatBytesHex(token, bytes);
  if (byteInfo.byteCount > 0) {
    addRow('UTF-8', `${byteInfo.hex} (${byteInfo.byteCount}B)`);
  }

  el.tokenPopover.append(head, grid);
  el.tokenPopover.classList.remove('hidden');

  const rect = target.getBoundingClientRect();
  const popRect = el.tokenPopover.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, rect.left + rect.width / 2 - popRect.width / 2));
  const top = rect.top - popRect.height - 8 >= 8 ? rect.top - popRect.height - 8 : rect.bottom + 8;
  el.tokenPopover.style.left = `${Math.round(left)}px`;
  el.tokenPopover.style.top = `${Math.round(top)}px`;
}

function createContinuationTokenSpan(delta, logprobEntry, samplingSnapshot, tokenIndex = 0, isReasoning = false) {
  if (!logprobEntry || !Array.isArray(logprobEntry.top_logprobs) || !logprobEntry.top_logprobs.length) {
    return document.createTextNode(delta);
  }

  const comp = computeSamplingComparison(logprobEntry.top_logprobs, samplingSnapshot);
  const matchIdx = comp.tokens.findIndex((t) => t.token === logprobEntry.token);
  const match = matchIdx >= 0 ? comp.tokens[matchIdx] : null;
  const maxProb = comp.maxProb || 0;
  const rawProb = Math.exp(logprobEntry.logprob);

  const info = match
    ? {
        token: delta,
        rank: matchIdx + 1,
        prob: match.prob,
        relative: match.relative,
        afterA: match.afterA,
        afterB: match.afterB,
        cutByA: match.afterA === null,
        surprisal: match.surprisal,
        bytes: logprobEntry.bytes || null
      }
    : {
        token: delta,
        rank: null,
        prob: rawProb,
        relative: maxProb > 0 ? rawProb / maxProb : null,
        afterA: null,
        afterB: null,
        cutByA: true,
        surprisal: computeSurprisal(rawProb),
        bytes: logprobEntry.bytes || null
      };

  const surp = info.surprisal ?? Infinity;
  let entropyLevel = 'low';
  if (surp > 2.0) entropyLevel = 'high';
  else if (surp > 1.0) entropyLevel = 'mid';

  const byteInfo = formatBytesHex(delta, info.bytes);
  const span = document.createElement('span');
  span.className = `cont-tok${info.cutByA ? ' cut-by-a' : ''}${isReasoning ? ' reasoning' : ''}`;
  span.dataset.entropy = entropyLevel;
  span.dataset.bpeParity = tokenIndex % 2 === 0 ? 'even' : 'odd';
  if (byteInfo.isMultiByte) {
    span.dataset.multibyte = 'true';
  }
  span.dataset.raw = delta;
  span.dataset.bpe = `${formatToken(delta).replace(/↵/g, '↵\n')}\u200B`;
  span.textContent = contViewMode === 'bpe' ? span.dataset.bpe : delta;
  span.addEventListener('mouseenter', () => showTokenPopover(span, info));
  span.addEventListener('mouseleave', hideTokenPopover);
  return { node: span, cutByA: info.cutByA };
}

async function runContinuations(variant) {
  if (!state.connection.model) {
    showError('Select a model first.');
    return;
  }
  if (contAbortController) {
    contAbortController.abort();
  }
  contAbortController = new AbortController();

  const count = state.continuations.count;
  const maxTokens = state.continuations.maxNewTokens;
  const minP = variant === 'A' ? state.sampling.minPA : state.sampling.minPB;
  const usePrefill = Boolean(activeProfile.assistant_prefill);
  const effectivePrefix = usePrefill ? state.input.assistantReply : '';
  const excludeThinking = state.continuations.excludeThinkingFromMaxTokens !== false
    && (state.sampling.thinking || 'default') !== 'off';

  let totalCutByA = 0;
  el.contPanel.classList.remove('hidden');
  el.contTitle.textContent = usePrefill
    ? `Continuations · ${variant} (T=${state.sampling.temperature}, min-p=${minP})`
    : `Continuations · ${variant} (T=${state.sampling.temperature}, min-p=${minP} · from User prompt)`;
  el.contCutSummary.classList.remove('hidden');
  el.contCutSummary.textContent = '0 below A cutoff';
  el.contList.innerHTML = '';
  el.stopCont.classList.remove('hidden');
  el.generateA.disabled = true;
  el.generateB.disabled = true;

  const cards = [];
  for (let i = 0; i < count; i++) {
    const item = document.createElement('div');
    item.className = 'cont-item';

    const head = document.createElement('div');
    head.className = 'cont-item-head';
    const leftHead = document.createElement('span');
    const titleSpan = document.createElement('span');
    titleSpan.textContent = `${variant} #${i + 1}`;
    const cardCutBadge = document.createElement('span');
    cardCutBadge.className = 'cont-card-cut hidden';
    leftHead.append(titleSpan, cardCutBadge);

    const statusSpan = document.createElement('span');
    statusSpan.textContent = 'streaming...';
    head.append(leftHead, statusSpan);

    const thinkDetails = document.createElement('details');
    thinkDetails.className = 'cont-think hidden';
    const thinkSummary = document.createElement('summary');
    thinkSummary.className = 'cont-think-summary';
    thinkSummary.textContent = 'Think';
    const thinkBody = document.createElement('div');
    thinkBody.className = 'cont-think-body';
    thinkDetails.append(thinkSummary, thinkBody);

    const body = document.createElement('div');
    if (effectivePrefix) {
      const prefixSpan = document.createElement('span');
      prefixSpan.className = 'cont-prefix';
      prefixSpan.textContent = effectivePrefix;
      body.appendChild(prefixSpan);
    }
    const genSpan = document.createElement('span');
    genSpan.className = 'cont-generated';
    body.appendChild(genSpan);

    item.append(head, thinkDetails, body);
    el.contList.appendChild(item);
    cards.push({
      statusSpan,
      genSpan,
      cardCutBadge,
      cardCutCount: 0,
      tokenCount: 0,
      thinkDetails,
      thinkSummary,
      thinkBody,
      thinkChars: 0,
      answerChars: 0
    });
  }

  const samplingSnapshot = {
    temperature: state.sampling.temperature,
    topP: state.sampling.topP ?? 1.0,
    minPA: state.sampling.minPA,
    minPB: state.sampling.minPB
  };
  const streamTopLogprobs = logprobsUnsupported
    ? 0
    : Math.max(1, Math.min(20, state.connection.topLogprobs || 20));
  if (logprobsUnsupported) el.contCutSummary.classList.add('hidden');
  else el.contCutSummary.classList.remove('hidden');

  const streamCard = async (card, topLogprobs, allowRetry = true) => {
    try {
      await streamContinuation(
        state.connection,
        {
          mode: state.input.mode,
          model: state.connection.model,
          userPrompt: state.input.userPrompt,
          assistantReply: effectivePrefix,
          thinking: state.sampling.thinking || 'default',
          extraBody: activeProfile.extra_body
        },
        {
          temperature: state.sampling.temperature,
          topP: state.sampling.topP ?? 1.0,
          minP,
          maxTokens,
          topLogprobs,
          excludeThinkingFromMaxTokens: excludeThinking
        },
        (delta, logprobEntry, isReasoning = false) => {
          const res = createContinuationTokenSpan(delta, logprobEntry, samplingSnapshot, card.tokenCount++, isReasoning);
          if (isReasoning === true) {
            card.thinkDetails.classList.remove('hidden');
            if (res instanceof Node) {
              card.thinkBody.appendChild(res);
            } else {
              card.thinkBody.appendChild(res.node);
            }
            card.thinkChars += delta.length;
            card.thinkSummary.textContent = `Think (${card.thinkChars} chars)`;
          } else {
            if (res instanceof Node) {
              card.genSpan.appendChild(res);
            } else {
              card.genSpan.appendChild(res.node);
              if (res.cutByA) {
                card.cardCutCount += 1;
                totalCutByA += 1;
                card.cardCutBadge.classList.remove('hidden');
                card.cardCutBadge.textContent = `${card.cardCutCount} below A`;
                el.contCutSummary.textContent = `${totalCutByA} below A cutoff`;
              }
            }
            card.answerChars += delta.length;
          }
        },
        contAbortController.signal
      );
      if (card.thinkChars > 0 && card.answerChars === 0) {
        card.statusSpan.textContent = 'done (thinking only)';
        const emptyAnswer = document.createElement('span');
        emptyAnswer.className = 'cont-empty-answer';
        emptyAnswer.textContent = '(No final answer yet — increase Max new tokens or open Think above)';
        card.genSpan.appendChild(emptyAnswer);
      } else {
        card.statusSpan.textContent = 'done';
      }
    } catch (err) {
      if (allowRetry && topLogprobs > 0 && isLogprobsUnsupportedError(err)) {
        setLogprobsUnavailable(true, err.message);
        el.contCutSummary.classList.add('hidden');
        card.genSpan.innerHTML = '';
        card.thinkBody.innerHTML = '';
        card.thinkDetails.classList.add('hidden');
        card.thinkSummary.textContent = 'Think';
        card.thinkChars = 0;
        card.answerChars = 0;
        card.cardCutBadge.classList.add('hidden');
        card.cardCutCount = 0;
        card.tokenCount = 0;
        await streamCard(card, 0, false);
        return;
      }
      card.statusSpan.textContent = err.name === 'AbortError' ? 'stopped' : `error: ${err.message}`;
    }
  };

  try {
    await Promise.all(cards.map((card) => streamCard(card, streamTopLogprobs)));
  } finally {
    el.stopCont.classList.add('hidden');
    el.generateA.disabled = false;
    el.generateB.disabled = false;
    contAbortController = null;
  }
}

// Popover toggle
function setPopoverOpen(open) {
  el.settingsPopover.classList.toggle('hidden', !open);
  el.settingsToggle.setAttribute('aria-expanded', String(open));
  updateSettingsUIState();
}

function tryCloseSettingsPopover() {
  if (isCheckingModels) return;
  if (!hasValidConnectionSelection()) {
    const proceed = window.confirm(
      'No valid inference server or model is currently selected. Close settings anyway?'
    );
    if (!proceed) return;
    setPopoverOpen(false);
    setLiveStatus('error', 'No valid model');
    showError('No valid inference server or model configured. Open Inference Server in the top-right pill to select a working endpoint.');
    return;
  }
  setPopoverOpen(false);
}

el.settingsToggle.addEventListener('click', () => {
  if (el.settingsPopover.classList.contains('hidden')) {
    setPopoverOpen(true);
  } else {
    tryCloseSettingsPopover();
  }
});
el.settingsClose.addEventListener('click', () => tryCloseSettingsPopover());

document.addEventListener('click', (e) => {
  if (
    !el.settingsPopover.classList.contains('hidden') &&
    !el.settingsPopover.contains(e.target) &&
    !el.settingsToggle.contains(e.target)
  ) {
    tryCloseSettingsPopover();
  }
});

function readConnectionInputs() {
  state.connection.baseUrl = el.baseUrl.value.trim();
  state.connection.apiKey = el.apiKey.value;
  state.connection.model = el.modelSelect.value || '';
  state.connection.topLogprobs = Math.max(1, Math.min(100, parseInt(el.topLogprobs.value, 10) || 20));
  state.connection.useProxy = el.useProxy.checked;
  updateHeaderPill();
  persist();
}

el.baseUrl.addEventListener('input', () => {
  const currentUrl = el.baseUrl.value.trim().replace(/\/+$/, '');
  if (currentUrl !== lastLoadedModelsUrl) {
    hasValidModel = false;
    setModelSelectPlaceholder('Click Refresh to load models');
  }
  updateSettingsUIState();
});

el.modelSelect.addEventListener('change', () => {
  updateSettingsUIState();
});

el.profileSelect.addEventListener('change', () => {
  applyProfile(el.profileSelect.value, true);
  loadModelsList(false);
});

el.refreshModels.addEventListener('click', () => {
  readConnectionInputs();
  loadModelsList(false);
});

el.settingsApply.addEventListener('click', async () => {
  readConnectionInputs();
  resetLogprobsCapabilities();
  setPopoverOpen(false);
  const currentUrl = (state.connection.baseUrl || '').replace(/\/+$/, '');
  if (!el.modelSelect.value || currentUrl !== lastLoadedModelsUrl) {
    await loadModelsList(true);
    return;
  }
  runInspect();
});

// Input events
el.inputMode.addEventListener('change', () => {
  state.input.mode = el.inputMode.value;
  resetSequenceBuffer();
  updateModeHintAndOptions();
  persist();
  runInspect();
});

el.userPrompt.addEventListener('input', () => {
  state.input.userPrompt = el.userPrompt.value;
  resetSequenceBuffer();
  persist();
  scheduleInspect();
});

el.assistantReply.addEventListener('input', () => {
  state = syncManualReply(state, el.assistantReply.value);
  persist();
  scheduleInspect();
});

el.clearBoth.addEventListener('click', () => {
  state.input.userPrompt = '';
  state = syncManualReply(state, '');
  state.branches = [];
  state.activeBranchId = null;
  resetSequenceBuffer();
  el.userPrompt.value = '';
  el.assistantReply.value = '';
  renderBranchBar();
  persist();
  scheduleInspect(150);
});

el.clearReply.addEventListener('click', () => {
  state = syncManualReply(state, '');
  resetSequenceBuffer();
  el.assistantReply.value = '';
  persist();
  runInspect();
});

el.undoToken.addEventListener('click', () => {
  state = undoToken(state);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  if (!activeProfile.assistant_prefill && revealedCount > 0) {
    revealedCount -= 1;
    activeSequenceIdx = Math.max(0, revealedCount - 1);
    const step = sequenceSteps[revealedCount] || sequenceSteps[0];
    if (step) {
      lastTopLogprobs = step.topLogprobs || [];
      el.seqTitle.textContent = `Stepping sequence · ${revealedCount}/${sequenceSteps.length} tokens (click any token to inspect)`;
      renderSequenceChips();
      renderComparison();
      return;
    }
  }
  runInspect();
});

el.sampleA?.addEventListener('click', () => handleSampleFromVariant('A'));
el.sampleB?.addEventListener('click', () => handleSampleFromVariant('B'));
el.fillA?.addEventListener('click', () => handleFillBranch('A'));
el.fillB?.addEventListener('click', () => handleFillBranch('B'));

// Sampling events (instant client-side recalculation, zero network calls)
function bindSliderAndInput(slider, numInput, key, maxSlider) {
  slider.addEventListener('input', () => {
    const val = parseFloat(slider.value);
    state.sampling[key] = val;
    numInput.value = String(val);
    persist();
    renderComparison();
  });
  numInput.addEventListener('input', () => {
    const val = parseFloat(numInput.value);
    if (Number.isNaN(val) || val < 0) return;
    state.sampling[key] = val;
    slider.value = String(Math.min(maxSlider, val));
    persist();
    renderComparison();
  });
}

bindSliderAndInput(el.tempSlider, el.tempInput, 'temperature', 3);
bindSliderAndInput(el.toppSlider, el.toppInput, 'topP', 1);
bindSliderAndInput(el.minpaSlider, el.minpaInput, 'minPA', 1);
bindSliderAndInput(el.minpbSlider, el.minpbInput, 'minPB', 1);

el.thinkingModeToggle.querySelectorAll('button').forEach(btn => {
  btn.addEventListener('click', () => {
    state.sampling.thinking = btn.dataset.thinking;
    el.thinkingModeToggle.querySelectorAll('button').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    resetSequenceBuffer();
    persist();
    runInspect();
  });
});

el.excludeThinkingMax.addEventListener('change', () => {
  state.continuations.excludeThinkingFromMaxTokens = el.excludeThinkingMax.checked;
  persist();
});

el.resetSampling.addEventListener('click', () => {
  const previousThinking = state.sampling.thinking || 'default';
  state = resetSampling(state);
  syncControlsFromState();
  persist();
  renderComparison();
  if ((state.sampling.thinking || 'default') !== previousThinking) {
    resetSequenceBuffer();
    runInspect();
  }
});

// Continuations events
el.contCount.addEventListener('change', () => {
  state.continuations.count = parseInt(el.contCount.value, 10) || 4;
  persist();
});
el.contMaxTokens.addEventListener('input', () => {
  state.continuations.maxNewTokens = Math.max(1, parseInt(el.contMaxTokens.value, 10) || 64);
  updateModeHintAndOptions();
  persist();
});
el.generateA.addEventListener('click', () => runContinuations('A'));
el.generateB.addEventListener('click', () => runContinuations('B'));
el.stopCont.addEventListener('click', () => {
  if (contAbortController) contAbortController.abort();
});
el.clearCont.addEventListener('click', () => {
  hideTokenPopover();
  el.contPanel.classList.add('hidden');
});
el.loadMoreTokens.addEventListener('click', () => {
  const maxLoad = activeProfile.raw_completions ? 100 : 20;
  state.connection.topLogprobs = Math.min(maxLoad, state.connection.topLogprobs + 20);
  el.topLogprobs.value = String(state.connection.topLogprobs);
  persist();
  runInspect();
});
el.clearSeq.addEventListener('click', () => {
  resetSequenceBuffer();
});

// Sequence view mode toggle
el.seqViewMode.querySelectorAll('.seq-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    seqViewMode = btn.dataset.mode;
    el.seqViewMode.querySelectorAll('.seq-mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    renderSequenceChips();
  });
});

// Continuations view mode toggle
if (el.contViewMode) {
  el.contViewMode.querySelectorAll('.seq-mode-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      contViewMode = btn.dataset.mode;
      el.contViewMode.querySelectorAll('.seq-mode-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      el.contList.dataset.viewMode = contViewMode;
      el.contList.querySelectorAll('.cont-tok').forEach(span => {
        span.textContent = contViewMode === 'bpe' ? (span.dataset.bpe ?? span.textContent) : (span.dataset.raw ?? span.textContent);
      });
    });
  });
}

// Filter events
el.tokenSearch.addEventListener('input', () => {
  state.filter.query = el.tokenSearch.value;
  renderComparison();
});
el.tokenFilter.addEventListener('change', () => {
  state.filter.view = el.tokenFilter.value;
  renderComparison();
});

// Chart panel toggle
el.chartToggle.addEventListener('click', () => {
  const isHidden = el.distChartPanel.classList.contains('hidden');
  el.distChartPanel.classList.toggle('hidden');
  el.chartToggle.textContent = isHidden ? 'Hide Chart' : 'Chart';
  
  if (isHidden && lastComparison) {
    renderDistributionChart();
  }
});

// Scale toggle buttons
document.querySelectorAll('.dist-chart-scale-toggle .seq-mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.dist-chart-scale-toggle .seq-mode-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    if (lastComparison && !el.distChartPanel.classList.contains('hidden')) {
      renderDistributionChart();
    }
  });
});

// Roll buttons
document.getElementById('roll-a').addEventListener('click', () => handleRoll('a'));
document.getElementById('roll-b').addEventListener('click', () => handleRoll('b'));

function renderDistributionChart() {
  if (!lastComparison || lastComparison.tokens.length === 0) {
    el.distChartSvg.innerHTML = '<div style="color: var(--text-muted); font-size: 12px;">No tokens to display</div>';
    return;
  }

  const activeScaleBtn = document.querySelector('.dist-chart-scale-toggle .seq-mode-btn.active');
  const scale = activeScaleBtn?.dataset.scale || 'linear';

  const svgString = buildDistributionChartSvg(lastComparison, { scale, width: 600, height: 96 });
  el.distChartSvg.innerHTML = svgString;
}

function handleRoll(which) {
  if (!lastComparison || lastComparison.tokens.length === 0) return;

  const key = which === 'a' ? 'afterA' : 'afterB';
  const label = which === 'a' ? 'A' : 'B';
  const roll = runMonteCarloRoll(lastComparison.tokens, key, 100);

  el.rollSummary.innerHTML = '';
  const title = document.createElement('strong');
  title.textContent = `Roll 100× (${label}):`;
  el.rollSummary.appendChild(title);

  roll.results.slice(0, 6).forEach(({ token, count, theoreticalProb }) => {
    const pill = document.createElement('span');
    pill.className = 'roll-pill';
    const theoPct = (theoreticalProb * 100).toFixed(1);
    pill.textContent = `${formatToken(token)} ${count}× (th ${theoPct}%)`;
    el.rollSummary.appendChild(pill);
  });

  if (roll.results.length > 6) {
    const more = document.createElement('span');
    more.textContent = `+${roll.results.length - 6} others`;
    el.rollSummary.appendChild(more);
  }

  el.rollSummary.classList.remove('hidden');
}

async function runEmpiricalEstimate() {
  empiricalAbortController?.abort();
  const controller = new AbortController();
  empiricalAbortController = controller;
  const draws = parseInt(el.empiricalDraws?.value, 10) || 32;

  el.empiricalRun.disabled = true;
  el.empiricalStop?.classList.remove('hidden');
  el.empiricalProgress?.classList.remove('hidden');
  if (el.empiricalProgress) el.empiricalProgress.textContent = `0 / ${draws}`;
  setLiveStatus('loading', 'Estimating ...');
  showError('');

  try {
    const res = await estimateNextTokenEmpirical(
      state.connection,
      {
        mode: state.input.mode,
        model: state.connection.model,
        userPrompt: state.input.userPrompt,
        assistantReply: state.input.assistantReply,
        thinking: state.sampling.thinking || 'default',
        extraBody: activeProfile.extra_body,
        temperature: state.sampling.temperature
      },
      { draws, concurrency: 4 },
      (progress) => {
        if (el.empiricalProgress) {
          el.empiricalProgress.textContent = `${progress.completed} / ${progress.total}`;
        }
        setLiveStatus('loading', `Estimating ... ${progress.completed}/${progress.total}`);
      },
      controller.signal
    );
    if (controller.signal.aborted || empiricalAbortController !== controller) return;

    lastTopLogprobs = res.topLogprobs || [];
    empiricalMeta = { sampleCount: res.sampleCount, failedCount: res.failedCount, temperature: res.temperature };
    el.modelInputJson.textContent = JSON.stringify(res.requestPayload, null, 2);
    setLogprobsUnavailable(true);
    renderComparison();
    if (el.logprobsModeBubble) {
      el.logprobsModeBubble.textContent = res.temperature !== state.sampling.temperature
        ? `Empirical (${res.sampleCount}×, T=${res.temperature} → ${state.sampling.temperature})`
        : `Empirical (${res.sampleCount}×, T=${res.temperature})`;
    }
    setLiveStatus('live', `Empirical · ${res.sampleCount} draws · ${Math.round(res.elapsedMs)} ms`);
    return true;
  } catch (err) {
    if (err.name === 'AbortError') {
      setLiveStatus('idle', 'Stopped');
    } else {
      setLiveStatus('error', 'Error');
      showError(err.message);
    }
    return false;
  } finally {
    if (empiricalAbortController === controller) {
      el.empiricalRun.disabled = false;
      el.empiricalStop?.classList.add('hidden');
      el.empiricalProgress?.classList.add('hidden');
      empiricalAbortController = null;
    }
  }
}

el.empiricalRun?.addEventListener('click', runEmpiricalEstimate);
el.empiricalStop?.addEventListener('click', () => {
  if (empiricalAbortController) empiricalAbortController.abort();
});

// Compare workspace logic
let lastDiffResult = null;

function switchWorkspaceMode(mode) {
  if (mode === 'predict') {
    el.mainWorkspace.style.display = '';
    el.compareWorkspace.classList.add('hidden');
    // Show all predict-specific elements
    document.querySelectorAll('.col-left, .col-right').forEach(el => {
      el.style.display = '';
    });
  } else if (mode === 'compare') {
    el.mainWorkspace.style.display = 'none';
    el.compareWorkspace.classList.remove('hidden');
  }

  // Update mode buttons
  el.workspaceModeToggle.querySelectorAll('.mode-btn').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
}

function setCompareStatus(text, isError = false) {
  const statusEl = document.getElementById('compare-status');
  if (!statusEl) return;
  statusEl.textContent = text;
  statusEl.classList.toggle('error', isError);
}

async function runCompare() {
  const promptA = el.promptAInput.value;
  const promptB = el.promptBInput.value;

  if (!promptA.trim() || !promptB.trim()) {
    setCompareStatus('Please enter both Prompt A and Prompt B to compare.', true);
    return;
  }

  if (!state.connection.model) {
    setCompareStatus('No model selected. Pick a model from the top-right pill first.', true);
    return;
  }

  el.compareBtn.disabled = true;
  el.compareBtn.textContent = 'Comparing...';
  setCompareStatus('Inspecting both prompts in parallel...');

  try {
    // Run both inspectNextToken calls in parallel (preserving exact whitespace/trailing spaces)
    const [resA, resB] = await Promise.all([
      inspectNextToken(
        state.connection,
        {
          mode: state.input.mode,
          model: state.connection.model,
          userPrompt: promptA,
          assistantReply: '',
          topLogprobs: state.connection.topLogprobs,
          thinking: state.sampling.thinking || 'default',
          extraBody: activeProfile.extra_body
        },
        null
      ),
      inspectNextToken(
        state.connection,
        {
          mode: state.input.mode,
          model: state.connection.model,
          userPrompt: promptB,
          assistantReply: '',
          topLogprobs: state.connection.topLogprobs,
          thinking: state.sampling.thinking || 'default',
          extraBody: activeProfile.extra_body
        },
        null
      )
    ]);

    // Compute diff using computePromptDiff
    const diffResult = computePromptDiff(
      resA.topLogprobs || [],
      resB.topLogprobs || [],
      { temperature: state.sampling.temperature }
    );

    lastDiffResult = { resA, resB, diffResult };
    renderDiffTable(diffResult);

    setCompareStatus(`Compared ${diffResult.rows.length} tokens · JS divergence = ${diffResult.jsDivergence.toFixed(3)} bit (0 = identical, 1 = completely different)`);
  } catch (err) {
    if (isLogprobsUnsupportedError(err)) {
      setCompareStatus('Logprobs are not supported by this model. Switch to a model with logprobs support to compare prompts.', true);
    } else {
      setCompareStatus(`Error: ${err.message}`, true);
    }
  } finally {
    el.compareBtn.disabled = false;
    el.compareBtn.textContent = 'Compare Prompts';
  }
}

function renderDiffTable(diffResult) {
  const { rows, jsDivergence } = diffResult;

  if (rows.length === 0) {
    showError('No tokens to compare.');
    return;
  }

  // Create or update diff table container
  let tableWrap = document.getElementById('diff-table-wrap');
  if (!tableWrap) {
    tableWrap = document.createElement('div');
    tableWrap.id = 'diff-table-wrap';
    tableWrap.className = 'diff-table-wrap';
    el.compareWorkspace.appendChild(tableWrap);
  }

  tableWrap.innerHTML = '';

  const table = document.createElement('table');
  table.className = 'diff-table';

  // Header
  const thead = document.createElement('thead');
  const headerRow = document.createElement('tr');
  ['Token', 'Prompt A', 'Prompt B', 'Δp', 'Status'].forEach(text => {
    const th = document.createElement('th');
    th.textContent = text;
    headerRow.appendChild(th);
  });
  thead.appendChild(headerRow);
  table.appendChild(thead);

  // Body
  const tbody = document.createElement('tbody');
  rows.forEach(row => {
    const tr = document.createElement('tr');

    // Token cell
    const tdToken = document.createElement('td');
    tdToken.className = 'diff-token-cell';
    tdToken.textContent = formatToken(row.token);
    tr.appendChild(tdToken);

    // Prob A cell
    const tdProbA = document.createElement('td');
    tdProbA.className = 'diff-prob-cell';
    tdProbA.textContent = row.prob1 > 0 ? fmtPct(row.prob1) : '—';
    tr.appendChild(tdProbA);

    // Prob B cell
    const tdProbB = document.createElement('td');
    tdProbB.className = 'diff-prob-cell';
    tdProbB.textContent = row.prob2 > 0 ? fmtPct(row.prob2) : '—';
    tr.appendChild(tdProbB);

    // Delta cell (green/red)
    const tdDelta = document.createElement('td');
    tdDelta.className = 'diff-delta-cell';
    if (row.deltaProb > 0.001) {
      tdDelta.classList.add('diff-delta-positive');
      tdDelta.textContent = `+${fmtPct(row.deltaProb)}`;
    } else if (row.deltaProb < -0.001) {
      tdDelta.classList.add('diff-delta-negative');
      tdDelta.textContent = fmtPct(row.deltaProb);
    } else {
      tdDelta.textContent = '—';
    }
    tr.appendChild(tdDelta);

    // Status cell
    const tdStatus = document.createElement('td');
    const statusBadge = document.createElement('span');
    statusBadge.className = `diff-status-badge diff-status-${row.status}`;
    statusBadge.textContent = row.status === 'both' ? 'Both' : row.status === 'only-1' ? 'A only' : 'B only';
    tdStatus.appendChild(statusBadge);
    tr.appendChild(tdStatus);

    tbody.appendChild(tr);
  });
  table.appendChild(tbody);

  tableWrap.appendChild(table);
}

// Mode switch event listeners
el.workspaceModeToggle.querySelectorAll('.mode-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const mode = btn.dataset.mode;
    switchWorkspaceMode(mode);
  });
});

// Compare button event listener
el.compareBtn.addEventListener('click', runCompare);

// Branch bar initialization (progressive disclosure: shown only when >= 2 branches exist)
const branchBar = document.getElementById('branch-bar');

function renderBranchBar() {
  if (!branchBar) return;

  const currentReply = state.input?.assistantReply || '';
  if (!Array.isArray(state.branches) || state.branches.length === 0) {
    state.branches = [{
      id: 'main',
      label: 'Main',
      replyTokens: currentReply ? [currentReply] : [],
      assistantReply: currentReply
    }];
    state.activeBranchId = 'main';
  } else if (!state.branches.some(b => b.id === 'main')) {
    state.branches.unshift({
      id: 'main',
      label: 'Main',
      replyTokens: currentReply ? [currentReply] : [],
      assistantReply: currentReply
    });
  }
  if (!state.activeBranchId || !state.branches.some(b => b.id === state.activeBranchId)) {
    state.activeBranchId = 'main';
  }

  branchBar.classList.remove('hidden');
  branchBar.innerHTML = '';
  state.branches.forEach(branch => {
    const tab = document.createElement('div');
    tab.className = `branch-tab${branch.id === state.activeBranchId ? ' active' : ''}`;
    tab.title = branch.assistantReply || '(empty)';

    const label = document.createElement('span');
    label.textContent = branch.label || branch.id;
    tab.appendChild(label);

    if (branch.id !== 'main') {
      const deleteBtn = document.createElement('button');
      deleteBtn.type = 'button';
      deleteBtn.className = 'branch-tab-delete';
      deleteBtn.textContent = '×';
      deleteBtn.title = 'Close branch';
      deleteBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        handleDeleteBranch(branch.id);
      });
      tab.appendChild(deleteBtn);
    }

    tab.addEventListener('click', () => handleSwitchBranch(branch.id));
    branchBar.appendChild(tab);
  });
}

function handleForkFromToken(token) {
  if (!token) return;
  if (el.assistantReply.value !== state.input.assistantReply) {
    state = syncManualReply(state, el.assistantReply.value);
  }
  state = forkBranch(state, token);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  renderBranchBar();
  runInspect();
}

function handleTruncateAndInspect(thinkSteps, keepCount) {
  const truncatedPrefill = buildTruncatedThinkPrefill(thinkSteps, keepCount);
  state = syncManualReply(state, truncatedPrefill);
  el.assistantReply.value = truncatedPrefill;
  persist();
  runInspect();
}

function handleDeleteBranch(branchId) {
  state = deleteBranch(state, branchId);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  renderBranchBar();
  runInspect();
}

function handleSwitchBranch(branchId) {
  if (branchId === state.activeBranchId) return;
  state = switchBranch(state, branchId);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  renderBranchBar();
  runInspect();
}

// Clear prompt buttons
el.clearPromptABtn.addEventListener('click', () => {
  el.promptAInput.value = '';
  el.promptAInput.focus();
});

el.clearPromptBBtn.addEventListener('click', () => {
  el.promptBInput.value = '';
  el.promptBInput.focus();
});

const copyAToBBtn = document.getElementById('copy-a-to-b-btn');
if (copyAToBBtn) {
  copyAToBBtn.addEventListener('click', () => {
    el.promptBInput.value = el.promptAInput.value;
    el.promptBInput.focus();
  });
}

// Theme switcher (System / Light / Dark)
const THEME_STORAGE_KEY = 'token-inspector-theme';
const THEME_META = {
  system: { icon: '◐', label: 'System' },
  light: { icon: '☀', label: 'Light' },
  dark: { icon: '☾', label: 'Dark' }
};

function initThemeSwitcher() {
  const toggleBtn = document.getElementById('theme-toggle');
  const menu = document.getElementById('theme-menu');
  const iconEl = document.getElementById('theme-active-icon');
  const labelEl = document.getElementById('theme-active-label');
  if (!toggleBtn || !menu) return;

  const setMenuOpen = (open) => {
    menu.classList.toggle('hidden', !open);
    toggleBtn.setAttribute('aria-expanded', String(open));
  };

  const applyTheme = (mode) => {
    const validMode = THEME_META[mode] ? mode : 'system';
    if (validMode === 'system') {
      delete document.documentElement.dataset.theme;
    } else {
      document.documentElement.dataset.theme = validMode;
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, validMode);
    } catch (e) {}

    iconEl.textContent = THEME_META[validMode].icon;
    labelEl.textContent = THEME_META[validMode].label;
    menu.querySelectorAll('.theme-option').forEach((opt) => {
      const isActive = opt.dataset.themeValue === validMode;
      opt.classList.toggle('active', isActive);
      opt.setAttribute('aria-checked', String(isActive));
    });
  };

  let savedTheme = 'system';
  try {
    savedTheme = localStorage.getItem(THEME_STORAGE_KEY) || 'system';
  } catch (e) {}
  applyTheme(savedTheme);

  toggleBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const isOpen = !menu.classList.contains('hidden');
    setMenuOpen(!isOpen);
  });

  menu.querySelectorAll('.theme-option').forEach((opt) => {
    opt.addEventListener('click', () => {
      applyTheme(opt.dataset.themeValue);
      setMenuOpen(false);
    });
  });

  document.addEventListener('click', (e) => {
    if (!menu.classList.contains('hidden') && !menu.contains(e.target) && !toggleBtn.contains(e.target)) {
      setMenuOpen(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !menu.classList.contains('hidden')) {
      setMenuOpen(false);
    }
  });
}

// Boot
initThemeSwitcher();
initTour();
syncControlsFromState();
renderBranchBar();
renderComparison();
initServerConfig().then(() => loadModelsList(true));
