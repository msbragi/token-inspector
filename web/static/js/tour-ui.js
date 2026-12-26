import { setPersistenceEnabled } from './state.js';
import {
  validateTourScript,
  createTourState,
  pushBubble,
  updateActiveBubbleStatus,
  scaleDelay,
  computeStepDelay,
  evaluatePreflight,
  getTourStrings,
  ALLOWED_SPEEDS
} from './tour-engine.js';

const DEFAULT_LANG = 'en';
const TOUR_ID_BY_LANG = {
  en: 'demo-en',
  it: 'demo-it'
};

class TourAbortError extends Error {
  constructor() {
    super('Tour aborted');
    this.name = 'TourAbortError';
  }
}

/**
 * Initializes the interactive guided tour controller.
 */
export function initTour() {
  const toggleBtn = document.getElementById('tour-toggle');
  const sidebar = document.getElementById('tour-sidebar');
  const titleEl = document.getElementById('tour-title');
  const langToggle = document.getElementById('tour-lang-toggle');
  const safeBadge = document.getElementById('tour-safe-badge');
  const progressText = document.getElementById('tour-progress-text');
  const progressFill = document.getElementById('tour-progress-fill');
  const bubblesEl = document.getElementById('tour-bubbles');
  const pauseBtn = document.getElementById('tour-pause-btn');
  const stepBtn = document.getElementById('tour-step-btn');
  const speedBtn = document.getElementById('tour-speed-btn');
  const stopBtn = document.getElementById('tour-stop-btn');
  const restoreBtn = document.getElementById('tour-restore-btn');
  const retryBtn = document.getElementById('tour-retry-btn');
  const settingsBtn = document.getElementById('tour-settings-btn');
  const shortcutsHint = document.getElementById('tour-shortcuts-hint');
  const closeBtn = document.getElementById('tour-close-btn');
  const cursorEl = document.getElementById('tour-cursor');
  const highlightEl = document.getElementById('tour-highlight');

  if (!toggleBtn || !sidebar || !bubblesEl || !cursorEl || !highlightEl) {
    return;
  }

  let currentLang = DEFAULT_LANG;
  let script = null;
  let tourState = null;
  let abortController = null;
  let pauseGate = null;
  let stepOncePending = false;
  let activeTargetEl = null;
  let bubbleSeq = 0;

  function applyLanguageUI(lang) {
    currentLang = lang === 'it' ? 'it' : 'en';
    const t = getTourStrings(currentLang);
    if (langToggle) {
      langToggle.querySelectorAll('button[data-lang]').forEach((btn) => {
        btn.classList.toggle('active', btn.dataset.lang === currentLang);
      });
    }
    if (safeBadge) safeBadge.textContent = t.stateProtected;
    stepBtn.textContent = t.step;
    stopBtn.textContent = t.stop;
    restoreBtn.textContent = t.restore;
    if (settingsBtn) settingsBtn.textContent = t.settings;
    if (retryBtn) retryBtn.textContent = t.retry;
    if (shortcutsHint) shortcutsHint.textContent = t.shortcuts;
    if (!script) titleEl.textContent = t.defaultTitle;
  }

  // Keep highlight aligned when scrolling or resizing
  const syncHighlightPosition = () => {
    if (!activeTargetEl || highlightEl.classList.contains('hidden')) return;
    const rect = activeTargetEl.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const pad = 4;
    highlightEl.style.transform = `translate3d(${Math.round(rect.left - pad)}px, ${Math.round(rect.top - pad)}px, 0)`;
    highlightEl.style.width = `${Math.round(rect.width + pad * 2)}px`;
    highlightEl.style.height = `${Math.round(rect.height + pad * 2)}px`;
  };

  window.addEventListener('scroll', syncHighlightPosition, { passive: true, capture: true });
  window.addEventListener('resize', syncHighlightPosition, { passive: true });

  function setCursorVisible(visible) {
    cursorEl.classList.toggle('hidden', !visible);
  }

  function setHighlightTarget(targetEl) {
    activeTargetEl = targetEl || null;
    if (!activeTargetEl) {
      highlightEl.classList.add('hidden');
      return;
    }
    highlightEl.classList.remove('hidden');
    syncHighlightPosition();
  }

  function moveCursorTo(x, y, durationMs) {
    cursorEl.style.transitionDuration = `${Math.max(80, durationMs)}ms`;
    cursorEl.style.transform = `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0)`;
  }

  function triggerClickRipple(x, y) {
    const ripple = document.createElement('div');
    ripple.className = 'tour-click-ripple';
    ripple.style.left = `${Math.round(x)}px`;
    ripple.style.top = `${Math.round(y)}px`;
    document.body.appendChild(ripple);
    cursorEl.classList.add('clicking');
    setTimeout(() => cursorEl.classList.remove('clicking'), 180);
    setTimeout(() => ripple.remove(), 550);
  }

  function updateControlsUI() {
    if (!tourState) return;
    const t = getTourStrings(currentLang);
    const isRunning = tourState.status === 'running';
    const isPaused = tourState.status === 'paused';
    const isActive = isRunning || isPaused;

    toggleBtn.classList.toggle('active', isActive);
    pauseBtn.disabled = !isActive;
    pauseBtn.textContent = isPaused ? t.resume : t.pause;
    stepBtn.disabled = !isPaused;
    stopBtn.disabled = !isActive;
    speedBtn.textContent = `${tourState.speed}×`;

    const finished = tourState.status === 'completed' || tourState.status === 'stopped' || tourState.status === 'error';
    const isPreflightError = tourState.status === 'error' && tourState.currentIndex < 0;
    restoreBtn.classList.toggle('hidden', !finished || isPreflightError);
    if (retryBtn) retryBtn.classList.toggle('hidden', tourState.status !== 'error');
    if (settingsBtn) settingsBtn.classList.toggle('hidden', !isPreflightError);

    const stepNum = Math.max(0, Math.min(tourState.currentIndex + 1, tourState.totalSteps));
    progressText.textContent = tourState.totalSteps > 0
      ? t.stepOf(stepNum, tourState.totalSteps)
      : t.ready;
    const pct = tourState.totalSteps > 0 ? Math.round((stepNum / tourState.totalSteps) * 100) : 0;
    progressFill.style.width = `${pct}%`;
  }

  function renderBubbleDom(bubble) {
    const node = document.createElement('div');
    node.className = `tour-bubble tour-bubble-${bubble.status}`;
    node.dataset.uid = String(bubble.uid);

    const head = document.createElement('div');
    head.className = 'tour-bubble-head';

    const dot = document.createElement('span');
    dot.className = 'tour-bubble-dot';
    head.appendChild(dot);

    const title = document.createElement('strong');
    title.className = 'tour-bubble-title';
    title.textContent = bubble.title || bubble.stepId;
    head.appendChild(title);

    const badge = document.createElement('span');
    badge.className = 'tour-bubble-badge';
    const actionLabels = getTourStrings(currentLang).actions;
    badge.textContent = actionLabels[bubble.action] || bubble.action;
    head.appendChild(badge);

    node.appendChild(head);

    if (bubble.message) {
      const body = document.createElement('p');
      body.className = 'tour-bubble-body';
      body.textContent = bubble.message;
      node.appendChild(body);
    }

    return node;
  }

  function syncBubbleClasses() {
    if (!tourState) return;
    const statusByUid = new Map(tourState.bubbles.map((b) => [String(b.uid), b.status]));
    bubblesEl.querySelectorAll('.tour-bubble:not(.leaving)').forEach((node) => {
      const st = statusByUid.get(node.dataset.uid);
      if (!st) return;
      node.classList.remove('tour-bubble-active', 'tour-bubble-done', 'tour-bubble-paused', 'tour-bubble-error');
      node.classList.add(`tour-bubble-${st}`);
    });
  }

  function enqueueBubble(bubbleData) {
    if (!tourState) return;
    const uid = ++bubbleSeq;
    const { queue, evicted } = pushBubble(
      tourState.bubbles,
      { ...bubbleData, uid },
      tourState.maxBubbles
    );
    tourState.bubbles = queue;

    // Fade out evicted FIFO bubbles cleanly
    evicted.forEach((old) => {
      const oldNode = bubblesEl.querySelector(`.tour-bubble[data-uid="${old.uid}"]`);
      if (oldNode && !oldNode.classList.contains('leaving')) {
        oldNode.classList.add('leaving');
        setTimeout(() => oldNode.remove(), 280);
      }
    });

    syncBubbleClasses();
    const newNode = renderBubbleDom(queue[queue.length - 1]);
    bubblesEl.appendChild(newNode);
  }

  function checkAborted(signal) {
    if (signal?.aborted) throw new TourAbortError();
  }

  async function waitIfPaused(signal) {
    checkAborted(signal);
    while (tourState && tourState.status === 'paused') {
      await new Promise((resolve) => {
        pauseGate = resolve;
      });
      checkAborted(signal);
    }
  }

  async function pauseableSleep(ms, signal) {
    let remaining = Math.max(0, ms);
    const slice = 80;
    while (remaining > 0) {
      await waitIfPaused(signal);
      const chunk = Math.min(slice, remaining);
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, chunk);
        if (signal) {
          signal.addEventListener('abort', () => {
            clearTimeout(timer);
            resolve();
          }, { once: true });
        }
      });
      checkAborted(signal);
      remaining -= chunk;
    }
  }

  function matchesWaitFor(cond) {
    const nodes = document.querySelectorAll(cond.selector);
    if (cond.hidden) {
      if (nodes.length === 0) return true;
      const el = nodes[0];
      return el.classList.contains('hidden') || el.offsetParent === null;
    }
    if (cond.visible) {
      if (nodes.length === 0) return false;
      const el = nodes[0];
      return !el.classList.contains('hidden') && el.offsetParent !== null;
    }
    if (cond.enabled) {
      if (nodes.length === 0) return false;
      return !nodes[0].disabled;
    }
    if (cond.disabled) {
      if (nodes.length === 0) return false;
      return Boolean(nodes[0].disabled);
    }
    if (typeof cond.minCount === 'number') {
      return nodes.length >= cond.minCount;
    }
    if (typeof cond.textContains === 'string') {
      if (nodes.length === 0) return false;
      return (nodes[0].textContent || '').includes(cond.textContains);
    }
    if (typeof cond.text === 'string') {
      if (nodes.length === 0) return false;
      return (nodes[0].textContent || '').trim() === cond.text.trim();
    }
    return nodes.length > 0;
  }

  async function waitForCondition(cond, timeoutMs, signal) {
    // Wait long enough for debounced UI triggers (e.g. scheduleInspect 300ms)
    // to transition into loading state before checking completion.
    const settleMs = typeof cond.settleMs === 'number' ? cond.settleMs : 550;
    await pauseableSleep(settleMs, signal);
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      await waitIfPaused(signal);
      if (matchesWaitFor(cond)) return { ok: true, reason: 'matched' };
      // Fail fast if live status reports Error / Disconnected while waiting for Live
      if (cond.selector === '#live-status-text' && cond.textContains === 'Live') {
        const liveText = (document.getElementById('live-status-text')?.textContent || '').trim();
        if (liveText === 'Error' || liveText === 'Disconnected' || liveText === 'No model selected') {
          return { ok: false, reason: `Stato modello: ${liveText}` };
        }
      }
      await pauseableSleep(180, signal);
    }
    return { ok: false, reason: 'Timeout scaduto' };
  }

  async function focusTarget(selector, defaults, signal) {
    const targetEl = document.querySelector(selector);
    if (!targetEl) {
      throw new Error(`Elemento non trovato: ${selector}`);
    }
    targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
    await pauseableSleep(scaleDelay(220, tourState.speed), signal);
    setHighlightTarget(targetEl);

    const rect = targetEl.getBoundingClientRect();
    const cx = rect.left + rect.width / 2;
    const cy = rect.top + rect.height / 2;
    const moveDuration = scaleDelay(defaults.moveMs, tourState.speed);
    setCursorVisible(true);
    moveCursorTo(cx, cy, moveDuration);
    await pauseableSleep(moveDuration, signal);
    syncHighlightPosition();
    return { targetEl, cx, cy };
  }

  async function executeStep(step, defaults, signal) {
    if (step.waitBeforeMs > 0) {
      await pauseableSleep(scaleDelay(step.waitBeforeMs, tourState.speed), signal);
    }

    if (step.action === 'note') {
      if (step.target) {
        await focusTarget(step.target, defaults, signal);
      } else {
        setHighlightTarget(null);
      }
      return;
    }

    if (step.action === 'wait') {
      const waitMs = step.durationMs ?? defaults.stepDelayMs;
      await pauseableSleep(scaleDelay(waitMs, tourState.speed), signal);
      return;
    }

    const { targetEl, cx, cy } = await focusTarget(step.target, defaults, signal);

    if (step.action === 'click') {
      triggerClickRipple(cx, cy);
      targetEl.click();
      await pauseableSleep(scaleDelay(140, tourState.speed), signal);
    } else if (step.action === 'type') {
      triggerClickRipple(cx, cy);
      targetEl.focus();
      if (step.clear) {
        targetEl.value = '';
      }
      const text = String(step.value ?? '');
      const charDelay = scaleDelay(defaults.typingMs, tourState.speed);
      for (let i = 0; i < text.length; i++) {
        await waitIfPaused(signal);
        targetEl.value += text[i];
        if (charDelay > 0) {
          await pauseableSleep(charDelay, signal);
        }
      }
      // Dispatch input + change once typing completes so we don't spam debounced model requests
      targetEl.dispatchEvent(new Event('input', { bubbles: true }));
      targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (step.action === 'setValue') {
      triggerClickRipple(cx, cy);
      targetEl.focus();
      targetEl.value = String(step.value ?? '');
      targetEl.dispatchEvent(new Event('input', { bubbles: true }));
      targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    } else if (step.action === 'select') {
      triggerClickRipple(cx, cy);
      targetEl.focus();
      targetEl.value = String(step.value ?? '');
      targetEl.dispatchEvent(new Event('change', { bubbles: true }));
    }

    if (step.waitFor) {
      const timeout = step.waitFor.timeoutMs || defaults.waitTimeoutMs;
      const waitRes = await waitForCondition(step.waitFor, timeout, signal);
      if (!waitRes.ok) {
        const t = getTourStrings(currentLang);
        enqueueBubble({
          stepId: step.id,
          action: 'wait',
          title: t.modelNotReadyTitle,
          message: t.modelNotReadyMsg(waitRes.reason),
          status: 'error'
        });
        pauseTour();
        await waitIfPaused(signal);
      }
    }
  }

  function releasePauseGate() {
    if (pauseGate) {
      const fn = pauseGate;
      pauseGate = null;
      fn();
    }
  }

  function pauseTour() {
    if (!tourState || tourState.status !== 'running') return;
    tourState.status = 'paused';
    tourState.bubbles = updateActiveBubbleStatus(tourState.bubbles, 'paused');
    syncBubbleClasses();
    updateControlsUI();
  }

  function resumeTour() {
    if (!tourState || tourState.status !== 'paused') return;
    stepOncePending = false;
    tourState.status = 'running';
    tourState.bubbles = updateActiveBubbleStatus(tourState.bubbles, 'active');
    syncBubbleClasses();
    updateControlsUI();
    releasePauseGate();
  }

  function stepOnce() {
    if (!tourState || tourState.status !== 'paused') return;
    stepOncePending = true;
    tourState.status = 'running';
    tourState.bubbles = updateActiveBubbleStatus(tourState.bubbles, 'active');
    syncBubbleClasses();
    updateControlsUI();
    releasePauseGate();
  }

  function stopTour(closeDrawer = false) {
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
    releasePauseGate();
    setPersistenceEnabled(true);
    setCursorVisible(false);
    setHighlightTarget(null);

    if (tourState && (tourState.status === 'running' || tourState.status === 'paused')) {
      const t = getTourStrings(currentLang);
      tourState.status = 'stopped';
      tourState.bubbles = updateActiveBubbleStatus(tourState.bubbles, 'done');
      syncBubbleClasses();
      enqueueBubble({
        stepId: 'stopped',
        action: 'note',
        title: t.stoppedTitle,
        message: t.stoppedMsg,
        status: 'done'
      });
    }
    updateControlsUI();

    if (closeDrawer) {
      sidebar.classList.add('hidden');
      document.body.classList.remove('tour-open');
    }
  }

  function checkUiConnectionState() {
    return evaluatePreflight({
      baseUrl: document.getElementById('base-url')?.value || '',
      model: document.getElementById('model-select')?.value || '',
      headerModelText: document.getElementById('header-model-name')?.textContent || '',
      liveStatusText: document.getElementById('live-status-text')?.textContent || ''
    }, currentLang);
  }

  async function startTour(tourId = TOUR_ID_BY_LANG[currentLang]) {
    if (tourState && (tourState.status === 'running' || tourState.status === 'paused')) {
      stopTour(false);
      return;
    }

    const fallbackId = TOUR_ID_BY_LANG[currentLang] || 'demo-en';
    const safeId = /^[a-zA-Z0-9_-]+$/.test(tourId) ? tourId : fallbackId;
    if (safeId.endsWith('-it')) applyLanguageUI('it');
    else if (safeId.endsWith('-en')) applyLanguageUI('en');

    const preflight = checkUiConnectionState();
    if (!preflight.ok) {
      sidebar.classList.remove('hidden');
      document.body.classList.add('tour-open');
      bubblesEl.innerHTML = '';
      tourState = createTourState({ steps: [] });
      tourState.status = 'error';
      enqueueBubble({
        stepId: 'preflight-error',
        action: 'note',
        title: preflight.title,
        message: preflight.message,
        status: 'error'
      });
      updateControlsUI();
      return;
    }

    try {
      const resp = await fetch(`./tours/${safeId}.json`, { cache: 'no-store' });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const raw = await resp.json();
      const validated = validateTourScript(raw);
      if (!validated.valid) {
        throw new Error(validated.errors.join('; '));
      }
      script = validated.script;
      applyLanguageUI(script.lang);
    } catch (err) {
      const t = getTourStrings(currentLang);
      sidebar.classList.remove('hidden');
      document.body.classList.add('tour-open');
      bubblesEl.innerHTML = '';
      tourState = createTourState({ steps: [] });
      tourState.status = 'error';
      enqueueBubble({
        stepId: 'load-error',
        action: 'note',
        title: t.loadErrorTitle,
        message: err.message || String(err),
        status: 'error'
      });
      updateControlsUI();
      return;
    }

    // Protect user's saved state in localStorage for the entire tour
    setPersistenceEnabled(false);

    tourState = createTourState(script);
    tourState.status = 'running';
    stepOncePending = false;
    abortController = new AbortController();
    const { signal } = abortController;

    titleEl.textContent = script.title;
    bubblesEl.innerHTML = '';
    sidebar.classList.remove('hidden');
    document.body.classList.add('tour-open');
    updateControlsUI();

    try {
      for (let i = 0; i < script.steps.length; i++) {
        await waitIfPaused(signal);
        tourState.currentIndex = i;
        const step = script.steps[i];

        enqueueBubble({
          stepId: step.id,
          action: step.action,
          title: step.title,
          message: step.message,
          status: 'active'
        });
        updateControlsUI();

        await executeStep(step, script.defaults, signal);

        const afterMs = computeStepDelay(step, script.defaults, tourState.speed);
        if (afterMs > 0) {
          await pauseableSleep(afterMs, signal);
        }

        if (stepOncePending && i < script.steps.length - 1) {
          stepOncePending = false;
          pauseTour();
        }
      }

      tourState.status = 'completed';
      tourState.bubbles = updateActiveBubbleStatus(tourState.bubbles, 'done');
      syncBubbleClasses();
    } catch (err) {
      if (!(err instanceof TourAbortError)) {
        const t = getTourStrings(currentLang);
        tourState.status = 'error';
        enqueueBubble({
          stepId: 'runtime-error',
          action: 'note',
          title: t.runtimeErrorTitle,
          message: err.message || String(err),
          status: 'error'
        });
      }
    } finally {
      setPersistenceEnabled(true);
      setCursorVisible(false);
      setHighlightTarget(null);
      abortController = null;
      updateControlsUI();
    }
  }

  // Event bindings
  applyLanguageUI(DEFAULT_LANG);

  if (langToggle) {
    langToggle.querySelectorAll('button[data-lang]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextLang = btn.dataset.lang === 'it' ? 'it' : 'en';
        if (nextLang === currentLang && tourState?.status === 'running') return;
        const wasActive = tourState && (tourState.status === 'running' || tourState.status === 'paused');
        if (wasActive) {
          if (abortController) {
            abortController.abort();
            abortController = null;
          }
          releasePauseGate();
          setPersistenceEnabled(true);
          setCursorVisible(false);
          setHighlightTarget(null);
          tourState.status = 'idle';
        }
        applyLanguageUI(nextLang);
        startTour(TOUR_ID_BY_LANG[nextLang]);
      });
    });
  }

  toggleBtn.addEventListener('click', () => {
    if (tourState && (tourState.status === 'running' || tourState.status === 'paused')) {
      stopTour(true);
    } else {
      startTour(TOUR_ID_BY_LANG[currentLang]);
    }
  });

  pauseBtn.addEventListener('click', () => {
    if (!tourState) return;
    if (tourState.status === 'running') pauseTour();
    else if (tourState.status === 'paused') resumeTour();
  });

  stepBtn.addEventListener('click', stepOnce);

  speedBtn.addEventListener('click', () => {
    if (!tourState) return;
    const idx = ALLOWED_SPEEDS.indexOf(tourState.speed);
    tourState.speed = ALLOWED_SPEEDS[(idx + 1) % ALLOWED_SPEEDS.length];
    updateControlsUI();
  });

  stopBtn.addEventListener('click', () => stopTour(false));

  restoreBtn.addEventListener('click', () => {
    setPersistenceEnabled(true);
    window.location.reload();
  });

  if (retryBtn) {
    retryBtn.addEventListener('click', () => startTour(TOUR_ID_BY_LANG[currentLang]));
  }

  if (settingsBtn) {
    settingsBtn.addEventListener('click', () => {
      document.getElementById('settings-toggle')?.click();
    });
  }

  closeBtn.addEventListener('click', () => stopTour(true));

  // Keyboard shortcuts while tour is active
  document.addEventListener('keydown', (e) => {
    if (!tourState || (tourState.status !== 'running' && tourState.status !== 'paused')) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      stopTour(false);
    } else if (e.code === 'Space' && document.activeElement?.tagName !== 'TEXTAREA' && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      if (tourState.status === 'running') pauseTour();
      else resumeTour();
    }
  });

  // Optional auto-start via URL (?tour=demo-en, ?tour=demo-it, or ?demo=1&lang=it)
  try {
    const params = new URLSearchParams(window.location.search);
    const langParam = params.get('lang');
    if (langParam === 'it' || langParam === 'en') {
      applyLanguageUI(langParam);
    }
    const tourParam = params.get('tour') || (params.get('demo') === '1' ? TOUR_ID_BY_LANG[currentLang] : '');
    if (tourParam) {
      setTimeout(() => startTour(tourParam), 700);
    }
  } catch (e) {}
}
