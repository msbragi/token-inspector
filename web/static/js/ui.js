import { computeSamplingComparison, sampleToken, formatToken } from './sampling.js';
import { fetchConfig, fetchModels, inspectNextToken, generateAndInspect, streamContinuation } from './api.js';
import {
  createDefaultState,
  appendToken,
  undoToken,
  syncManualReply,
  resetSampling,
  filterTokens,
  loadState,
  saveState
} from './state.js';

// Merge saved state safely with defaults
function initAppState() {
  const defaults = createDefaultState();
  const saved = loadState();
  return {
    connection: { ...defaults.connection, ...(saved?.connection || {}) },
    input: { ...defaults.input, ...(saved?.input || {}) },
    sampling: { ...defaults.sampling, ...(saved?.sampling || {}) },
    continuations: { ...defaults.continuations, ...(saved?.continuations || {}), running: false, items: [] },
    filter: { ...defaults.filter, ...(saved?.filter || {}) }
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
let inspectDebounceTimer = null;
let runLoopActive = false;
let contAbortController = null;

const el = {
  // Header & settings
  settingsToggle: document.getElementById('settings-toggle'),
  headerModelName: document.getElementById('header-model-name'),
  settingsPopover: document.getElementById('settings-popover'),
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

  // Input card
  inputMode: document.getElementById('input-mode'),
  clearBoth: document.getElementById('clear-both'),
  userPrompt: document.getElementById('user-prompt'),
  undoToken: document.getElementById('undo-token'),
  assistantReply: document.getElementById('assistant-reply'),
  prefillBadge: document.getElementById('prefill-badge'),
  modeHint: document.getElementById('mode-hint'),
  sampleOne: document.getElementById('sample-one'),
  runToggle: document.getElementById('run-toggle'),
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
  cardBMinP: document.getElementById('card-b-minp'),
  cardBKept: document.getElementById('card-b-kept'),
  cardBBar: document.getElementById('card-b-bar'),
  cardBMeta: document.getElementById('card-b-meta'),
  cardBTrunc: document.getElementById('card-b-trunc'),

  // Continuations
  contCount: document.getElementById('cont-count'),
  contMaxTokens: document.getElementById('cont-max-tokens'),
  generateA: document.getElementById('generate-a'),
  generateB: document.getElementById('generate-b'),
  stopCont: document.getElementById('stop-cont'),
  contPanel: document.getElementById('continuations-panel'),
  contTitle: document.getElementById('continuations-title'),
  contCutSummary: document.getElementById('continuations-cut-summary'),
  clearCont: document.getElementById('clear-continuations'),
  contList: document.getElementById('continuations-list'),

  // Sequence panel (single-pass Generate & Inspect)
  seqPanel: document.getElementById('sequence-panel'),
  seqTitle: document.getElementById('sequence-title'),
  clearSeq: document.getElementById('clear-sequence'),
  seqChips: document.getElementById('sequence-chips'),

  // Table & filters
  tokenSearch: document.getElementById('token-search'),
  tokenFilter: document.getElementById('token-filter'),
  massSummary: document.getElementById('mass-summary'),
  tokenTbody: document.getElementById('token-tbody'),
  loadMoreWrap: document.getElementById('load-more-wrap'),
  loadMoreTokens: document.getElementById('load-more-tokens'),
  tokenPopover: document.getElementById('token-popover')
};

const MODE_HINTS = {
  'chat-prefill': 'Assistant prefill continues directly from your reply prefix via /chat/completions.',
  'chat-direct': 'Direct reply prepends <think></think> before your assistant prefix to skip reasoning.',
  'raw': 'Raw completion sends User prompt + Assistant reply directly to /completions (if supported by engine).'
};

function persist() {
  saveState({
    ...state,
    continuations: {
      count: state.continuations.count,
      maxNewTokens: state.continuations.maxNewTokens,
      running: false,
      items: []
    }
  });
}

function setLiveStatus(kind, text) {
  el.liveStatus.className = `live-status ${kind}`;
  el.liveStatusText.textContent = text;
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
  const rawOpt = el.inputMode.querySelector('option[value="raw"]');
  if (rawOpt) {
    rawOpt.disabled = !activeProfile.raw_completions;
    if (!activeProfile.raw_completions && state.input.mode === 'raw') {
      state.input.mode = 'chat-prefill';
      el.inputMode.value = 'chat-prefill';
    }
  }
  el.prefillBadge.classList.toggle('hidden', Boolean(activeProfile.assistant_prefill));
  const baseHint = MODE_HINTS[state.input.mode] || '';
  el.modeHint.textContent = activeProfile.assistant_prefill
    ? baseHint
    : `Single-pass mode (prefill disabled in profile): step-by-step generation stops after ${state.continuations.maxNewTokens} tokens. Increase "Max new tokens" for a longer sequence.`;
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
  sequenceSteps.slice(0, visibleCount).forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `seq-chip${idx === activeSequenceIdx ? ' active' : ''}`;
    btn.textContent = formatToken(step.token);
    btn.title = `Step #${idx + 1}: click to inspect A vs B distribution`;
    btn.addEventListener('click', () => {
      activeSequenceIdx = idx;
      lastTopLogprobs = step.topLogprobs || [];
      renderSequenceChips();
      renderComparison();
    });
    el.seqChips.appendChild(btn);
  });
}

function applyProfile(profileId, resetModel = true) {
  if (!serverConfig?.profiles?.[profileId]) return;
  activeProfileId = profileId;
  const p = serverConfig.profiles[profileId];
  activeProfile = {
    assistant_prefill: Boolean(p.assistant_prefill),
    raw_completions: Boolean(p.raw_completions),
    extra_body: p.extra_body || null
  };
  state.connection.baseUrl = p.base_url || state.connection.baseUrl;
  if (p.use_proxy !== undefined) state.connection.useProxy = Boolean(p.use_proxy);
  if (resetModel && p.default_model) state.connection.model = p.default_model;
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
  el.modeHint.textContent = MODE_HINTS[state.input.mode] || '';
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
  el.tokenSearch.value = state.filter.query;
  el.tokenFilter.value = state.filter.view;
}

function renderRatioPill(pillEl, keptCount, fetchedCount, truncated, totalClass) {
  pillEl.innerHTML = '';
  if (!fetchedCount) {
    pillEl.classList.add('hidden');
    return;
  }
  pillEl.classList.remove('hidden');
  const numSpan = document.createElement('span');
  numSpan.className = truncated ? 'ratio-warn' : 'ratio-ok';
  numSpan.textContent = truncated ? `${keptCount}+` : String(keptCount);

  const sep = document.createTextNode(' / ');

  const totSpan = document.createElement('span');
  totSpan.className = totalClass;
  totSpan.textContent = modelVocabSize ? modelVocabSize.toLocaleString() : `top-${fetchedCount}`;

  pillEl.title = truncated
    ? `At least ${keptCount} tokens pass the cutoff (reached top-${fetchedCount} window). Click Load more below to fetch more.`
    : `${keptCount} kept out of ${fetchedCount} inspected tokens${modelVocabSize ? ` (${modelVocabSize.toLocaleString()} vocab)` : ''}.`;
  pillEl.append(numSpan, sep, totSpan);
}

function renderComparison() {
  lastComparison = computeSamplingComparison(lastTopLogprobs, state.sampling);
  const { tokens, capturedMass, resultsA, resultsB } = lastComparison;

  // Card A
  el.cardAMinP.textContent = `min-p ${state.sampling.minPA}`;
  el.cardAKept.textContent = `${resultsA.keptCount}${resultsA.truncatedByTopN ? '+' : ''} kept`;
  el.cardABar.style.width = `${Math.max(0, Math.min(100, (1 - resultsA.removedMass) * 100)).toFixed(1)}%`;
  el.cardAMeta.textContent = `${fmtPct(resultsA.removedMass)} probability removed · ${fmtPct(resultsA.cutoffProb)} cutoff`;
  renderRatioPill(el.cardATrunc, resultsA.keptCount, tokens.length, resultsA.truncatedByTopN, 'ratio-total-a');

  // Card B
  el.cardBMinP.textContent = `min-p ${state.sampling.minPB}`;
  el.cardBKept.textContent = `${resultsB.keptCount}${resultsB.truncatedByTopN ? '+' : ''} kept`;
  el.cardBBar.style.width = `${Math.max(0, Math.min(100, (1 - resultsB.removedMass) * 100)).toFixed(1)}%`;
  el.cardBMeta.textContent = `${fmtPct(resultsB.removedMass)} probability removed · ${fmtPct(resultsB.cutoffProb)} cutoff`;
  renderRatioPill(el.cardBTrunc, resultsB.keptCount, tokens.length, resultsB.truncatedByTopN, 'ratio-total-b');

  el.massSummary.textContent = `Top ${tokens.length} tokens · ${fmtPct(capturedMass)} mass captured (T=1 base)`;

  const maxLoad = activeProfile.raw_completions ? 100 : 20;
  const canLoadMore = tokens.length > 0 && state.connection.topLogprobs < maxLoad;
  el.loadMoreWrap.classList.toggle('hidden', !canLoadMore);
  if (canLoadMore) {
    const nextCount = Math.min(maxLoad, state.connection.topLogprobs + 20);
    el.loadMoreTokens.textContent = `Load more (${state.connection.topLogprobs} → ${nextCount})`;
  }

  renderTable(tokens, resultsA.cutoffIndex, resultsB.cutoffIndex);
}

function createCutoffRow(label, cls) {
  const tr = document.createElement('tr');
  tr.className = 'cutoff-row';
  const td = document.createElement('td');
  td.colSpan = 6;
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
    td.colSpan = 6;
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
    td.colSpan = 6;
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
    el.tokenTbody.appendChild(tr);
  });
}

async function runInspect() {
  if (!state.connection.model) {
    setLiveStatus('error', 'No model selected');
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
        extraBody: activeProfile.extra_body
      },
      inspectAbortController.signal
    );

    lastTopLogprobs = res.topLogprobs || [];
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
    setLiveStatus('error', 'Error');
    showError(err.message);
    return false;
  }
}

function scheduleInspect(delayMs = 300) {
  clearTimeout(inspectDebounceTimer);
  inspectDebounceTimer = setTimeout(() => {
    runInspect();
  }, delayMs);
}

function handleAppendToken(token) {
  state = appendToken(state, token);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  runInspect();
}

async function handleSampleOne() {
  if (!activeProfile.assistant_prefill) {
    // Buffered single-pass stepping for engines without assistant prefill (e.g. Strata)
    if (!state.connection.model) {
      showError('Select a model first.');
      return false;
    }
    if (sequenceSteps.length > 0 && revealedCount >= sequenceSteps.length) {
      showError(
        `End of sequence (${revealedCount}/${sequenceSteps.length} tokens reached). Increase "Max new tokens" to generate a longer sequence.`,
        true
      );
      setLiveStatus('live', `End (${revealedCount}/${sequenceSteps.length})`);
      return false;
    }
    if (!sequenceSteps.length) {
      el.sampleOne.disabled = true;
      setLiveStatus('loading', 'Generating sequence...');
      showError('');
      try {
        const res = await generateAndInspect(
          state.connection,
          {
            mode: state.input.mode,
            model: state.connection.model,
            userPrompt: state.input.userPrompt,
            assistantReply: state.input.assistantReply,
            topLogprobs: state.connection.topLogprobs,
            extraBody: activeProfile.extra_body
          },
          {
            temperature: state.sampling.temperature,
            topP: state.sampling.topP ?? 1.0,
            minP: state.sampling.minPA,
            maxTokens: state.continuations.maxNewTokens
          }
        );
        sequenceSteps = res.steps;
        revealedCount = 0;
        el.modelInputJson.textContent = JSON.stringify(res.requestPayload, null, 2);
        setLiveStatus('live', `Live · ${Math.round(res.elapsedMs || 0)} ms`);
      } catch (err) {
        setLiveStatus('error', 'Error');
        showError(err.message);
        return false;
      } finally {
        el.sampleOne.disabled = false;
      }
    }

    if (!sequenceSteps.length) return false;
    const step = sequenceSteps[revealedCount];
    const isFirstBufferedToken = revealedCount === 0;
    revealedCount += 1;
    activeSequenceIdx = revealedCount - 1;
    let tokenToAppend = step.token;
    if (
      isFirstBufferedToken &&
      state.input.assistantReply &&
      !/\s$/.test(state.input.assistantReply) &&
      tokenToAppend &&
      !/^[\s.,;:!?)]/.test(tokenToAppend)
    ) {
      tokenToAppend = ' ' + tokenToAppend;
    }
    state = appendToken(state, tokenToAppend);
    el.assistantReply.value = state.input.assistantReply;
    persist();

    // Show distribution for the next step (or current step if at end)
    const nextStep = sequenceSteps[revealedCount] || step;
    lastTopLogprobs = nextStep.topLogprobs || [];
    el.seqTitle.textContent = `Stepping sequence · ${revealedCount}/${sequenceSteps.length} tokens (click any token to inspect)`;
    renderSequenceChips();
    renderComparison();
    return true;
  }

  if (!lastComparison || !lastComparison.tokens.length) {
    const ok = await runInspect();
    if (!ok || !lastComparison?.tokens.length) return false;
  }
  const picked = sampleToken(lastComparison.tokens, 'afterA');
  if (!picked) return false;
  state = appendToken(state, picked.token);
  el.assistantReply.value = state.input.assistantReply;
  persist();
  return runInspect();
}

async function toggleRunLoop() {
  if (!activeProfile.assistant_prefill) {
    // Single-pass Generate & Inspect for engines without assistant prefill (e.g. Strata)
    if (!state.connection.model) {
      showError('Select a model first.');
      return;
    }
    el.runToggle.disabled = true;
    el.runToggle.textContent = 'Running...';
    setLiveStatus('loading', 'Generating sequence...');
    showError('');
    try {
      const res = await generateAndInspect(
        state.connection,
        {
          mode: state.input.mode,
          model: state.connection.model,
          userPrompt: state.input.userPrompt,
          assistantReply: state.input.assistantReply,
          topLogprobs: state.connection.topLogprobs,
          extraBody: activeProfile.extra_body
        },
        {
          temperature: state.sampling.temperature,
          topP: state.sampling.topP ?? 1.0,
          minP: state.sampling.minPA,
          maxTokens: state.continuations.maxNewTokens
        }
      );
      sequenceSteps = res.steps;
      revealedCount = res.steps.length;
      activeSequenceIdx = 0;
      lastTopLogprobs = sequenceSteps[0]?.topLogprobs || [];
      el.seqTitle.textContent = `Generated sequence · ${sequenceSteps.length} tokens (click any token to inspect)`;
      renderSequenceChips();
      renderComparison();
      el.modelInputJson.textContent = JSON.stringify(res.requestPayload, null, 2);
      setLiveStatus('live', `Live · ${Math.round(res.elapsedMs || 0)} ms`);
    } catch (err) {
      setLiveStatus('error', 'Error');
      showError(err.message);
    } finally {
      el.runToggle.disabled = false;
      el.runToggle.textContent = '▶ Run';
    }
    return;
  }

  if (runLoopActive) {
    runLoopActive = false;
    el.runToggle.textContent = '▶ Run';
    return;
  }
  runLoopActive = true;
  el.runToggle.textContent = '■ Stop';

  const maxSteps = 40;
  for (let i = 0; i < maxSteps && runLoopActive; i++) {
    const ok = await handleSampleOne();
    if (!ok) break;
  }
  runLoopActive = false;
  el.runToggle.textContent = '▶ Run';
}

async function loadModelsList(autoInspect = false) {
  el.settingsStatus.className = 'settings-status';
  el.settingsStatus.textContent = 'Loading models...';
  try {
    const models = await fetchModels(state.connection);
    el.modelSelect.innerHTML = '';
    if (!models.length) {
      const opt = document.createElement('option');
      opt.value = '';
      opt.textContent = 'No models returned';
      el.modelSelect.appendChild(opt);
      el.settingsStatus.textContent = 'Connected, but /models returned empty list.';
      return;
    }

    models.forEach((m) => {
      const opt = document.createElement('option');
      opt.value = m.id;
      opt.textContent = m.id;
      el.modelSelect.appendChild(opt);
    });

    const found = models.find((m) => m.id === state.connection.model) || models[0];
    state.connection.model = found.id;
    modelContextLength = found.context_length || found.meta?.n_ctx || found.limit?.context || null;
    modelVocabSize = found.meta?.n_vocab || null;
    el.modelSelect.value = found.id;
    updateHeaderPill();
    el.settingsStatus.textContent = `Loaded ${models.length} model(s).`;
    persist();

    if (autoInspect) {
      runInspect();
    }
  } catch (err) {
    el.settingsStatus.className = 'settings-status error';
    el.settingsStatus.textContent = `Failed to load models: ${err.message}`;
    el.headerModelName.textContent = state.connection.model || 'Disconnected';
    setLiveStatus('error', 'Disconnected');
  }
}

function hideTokenPopover() {
  el.tokenPopover.classList.add('hidden');
}

function showTokenPopover(target, info) {
  const { token, rank, prob, relative, afterA, afterB, cutByA } = info;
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

  el.tokenPopover.append(head, grid);
  el.tokenPopover.classList.remove('hidden');

  const rect = target.getBoundingClientRect();
  const popRect = el.tokenPopover.getBoundingClientRect();
  const left = Math.max(8, Math.min(window.innerWidth - popRect.width - 8, rect.left + rect.width / 2 - popRect.width / 2));
  const top = rect.top - popRect.height - 8 >= 8 ? rect.top - popRect.height - 8 : rect.bottom + 8;
  el.tokenPopover.style.left = `${Math.round(left)}px`;
  el.tokenPopover.style.top = `${Math.round(top)}px`;
}

function createContinuationTokenSpan(delta, logprobEntry, samplingSnapshot) {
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
        cutByA: match.afterA === null
      }
    : {
        token: delta,
        rank: null,
        prob: rawProb,
        relative: maxProb > 0 ? rawProb / maxProb : null,
        afterA: null,
        afterB: null,
        cutByA: true
      };

  const span = document.createElement('span');
  span.className = `cont-tok${info.cutByA ? ' cut-by-a' : ''}`;
  span.textContent = delta;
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

    item.append(head, body);
    el.contList.appendChild(item);
    cards.push({ statusSpan, genSpan, cardCutBadge, cardCutCount: 0 });
  }

  const samplingSnapshot = {
    temperature: state.sampling.temperature,
    topP: state.sampling.topP ?? 1.0,
    minPA: state.sampling.minPA,
    minPB: state.sampling.minPB
  };
  const streamTopLogprobs = Math.max(1, Math.min(20, state.connection.topLogprobs || 20));

  try {
    await Promise.all(
      cards.map(async (card) => {
        try {
          await streamContinuation(
            state.connection,
            {
              mode: state.input.mode,
              model: state.connection.model,
              userPrompt: state.input.userPrompt,
              assistantReply: effectivePrefix,
              extraBody: activeProfile.extra_body
            },
            {
              temperature: state.sampling.temperature,
              topP: state.sampling.topP ?? 1.0,
              minP,
              maxTokens,
              topLogprobs: streamTopLogprobs
            },
            (delta, logprobEntry) => {
              const res = createContinuationTokenSpan(delta, logprobEntry, samplingSnapshot);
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
            },
            contAbortController.signal
          );
          card.statusSpan.textContent = 'done';
        } catch (err) {
          card.statusSpan.textContent = err.name === 'AbortError' ? 'stopped' : `error: ${err.message}`;
        }
      })
    );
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
}

el.settingsToggle.addEventListener('click', () => {
  setPopoverOpen(el.settingsPopover.classList.contains('hidden'));
});
el.settingsClose.addEventListener('click', () => setPopoverOpen(false));

document.addEventListener('click', (e) => {
  if (
    !el.settingsPopover.classList.contains('hidden') &&
    !el.settingsPopover.contains(e.target) &&
    !el.settingsToggle.contains(e.target)
  ) {
    setPopoverOpen(false);
  }
});

function readConnectionInputs() {
  state.connection.baseUrl = el.baseUrl.value.trim();
  state.connection.apiKey = el.apiKey.value;
  state.connection.model = el.modelSelect.value || state.connection.model;
  state.connection.topLogprobs = Math.max(1, Math.min(100, parseInt(el.topLogprobs.value, 10) || 20));
  state.connection.useProxy = el.useProxy.checked;
  el.headerModelName.textContent = state.connection.model || 'Select model';
  persist();
}

el.profileSelect.addEventListener('change', () => {
  applyProfile(el.profileSelect.value, true);
  loadModelsList(false);
});

el.refreshModels.addEventListener('click', () => {
  readConnectionInputs();
  loadModelsList(false);
});

el.settingsApply.addEventListener('click', () => {
  readConnectionInputs();
  setPopoverOpen(false);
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
  resetSequenceBuffer();
  el.userPrompt.value = '';
  el.assistantReply.value = '';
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

el.sampleOne.addEventListener('click', () => handleSampleOne());
el.runToggle.addEventListener('click', () => toggleRunLoop());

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

el.resetSampling.addEventListener('click', () => {
  state = resetSampling(state);
  syncControlsFromState();
  persist();
  renderComparison();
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

// Filter events
el.tokenSearch.addEventListener('input', () => {
  state.filter.query = el.tokenSearch.value;
  renderComparison();
});
el.tokenFilter.addEventListener('change', () => {
  state.filter.view = el.tokenFilter.value;
  renderComparison();
});

// Boot
syncControlsFromState();
renderComparison();
initServerConfig().then(() => loadModelsList(true));
