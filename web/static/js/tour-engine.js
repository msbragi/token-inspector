/**
 * Pure tour engine: script validation, FIFO bubble queue management,
 * timing/speed scaling, and tour state helpers.
 * Zero DOM dependencies so it can be unit tested directly in Node.
 */

export const VALID_ACTIONS = new Set([
  'note',
  'click',
  'type',
  'setValue',
  'select',
  'wait'
]);

export const DEFAULT_TOUR_SETTINGS = Object.freeze({
  stepDelayMs: 2800,
  typingMs: 38,
  moveMs: 650,
  maxBubbles: 5,
  waitTimeoutMs: 25000
});

export const ALLOWED_SPEEDS = Object.freeze([0.5, 1, 1.5, 2]);

/**
 * Validates and normalizes an external tour JSON script.
 * Returns { valid: boolean, errors: string[], script: object | null }.
 */
export function validateTourScript(raw) {
  const errors = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { valid: false, errors: ['Tour script must be a JSON object'], script: null };
  }

  if (typeof raw.id !== 'string' || !raw.id.trim()) {
    errors.push('Tour script requires a non-empty string "id"');
  }
  if (typeof raw.title !== 'string' || !raw.title.trim()) {
    errors.push('Tour script requires a non-empty string "title"');
  }
  if (!Array.isArray(raw.steps) || raw.steps.length === 0) {
    errors.push('Tour script requires a non-empty "steps" array');
  }

  const rawDefaults = (raw.defaults && typeof raw.defaults === 'object') ? raw.defaults : {};
  const defaults = {
    stepDelayMs: toPositiveNumber(rawDefaults.stepDelayMs, DEFAULT_TOUR_SETTINGS.stepDelayMs),
    typingMs: toPositiveNumber(rawDefaults.typingMs, DEFAULT_TOUR_SETTINGS.typingMs),
    moveMs: toPositiveNumber(rawDefaults.moveMs, DEFAULT_TOUR_SETTINGS.moveMs),
    maxBubbles: Math.max(1, Math.floor(toPositiveNumber(rawDefaults.maxBubbles, DEFAULT_TOUR_SETTINGS.maxBubbles))),
    waitTimeoutMs: toPositiveNumber(rawDefaults.waitTimeoutMs, DEFAULT_TOUR_SETTINGS.waitTimeoutMs)
  };

  const steps = [];
  if (Array.isArray(raw.steps)) {
    raw.steps.forEach((step, idx) => {
      const label = `steps[${idx}]`;
      if (!step || typeof step !== 'object' || Array.isArray(step)) {
        errors.push(`${label} must be an object`);
        return;
      }
      if (!VALID_ACTIONS.has(step.action)) {
        errors.push(`${label}.action "${step.action}" is not supported`);
        return;
      }
      if (['click', 'type', 'setValue', 'select'].includes(step.action)) {
        if (typeof step.target !== 'string' || !step.target.trim()) {
          errors.push(`${label} ("${step.action}") requires a non-empty CSS "target"`);
        }
      }
      if (['type', 'setValue', 'select'].includes(step.action) && step.value === undefined) {
        errors.push(`${label} ("${step.action}") requires a "value"`);
      }
      if (step.waitFor !== undefined && step.waitFor !== null) {
        if (typeof step.waitFor !== 'object' || typeof step.waitFor.selector !== 'string' || !step.waitFor.selector.trim()) {
          errors.push(`${label}.waitFor must be an object with a non-empty "selector"`);
        }
      }

      steps.push({
        id: typeof step.id === 'string' && step.id.trim() ? step.id.trim() : `step-${idx + 1}`,
        action: step.action,
        target: typeof step.target === 'string' ? step.target.trim() : null,
        value: step.value,
        clear: Boolean(step.clear),
        title: typeof step.title === 'string' ? step.title : '',
        message: typeof step.message === 'string' ? step.message : '',
        waitBeforeMs: typeof step.waitBeforeMs === 'number' && step.waitBeforeMs >= 0 ? step.waitBeforeMs : 0,
        waitAfterMs: typeof step.waitAfterMs === 'number' && step.waitAfterMs >= 0 ? step.waitAfterMs : null,
        durationMs: typeof step.durationMs === 'number' && step.durationMs >= 0 ? step.durationMs : null,
        waitFor: step.waitFor || null,
        screenshot: typeof step.screenshot === 'string' ? step.screenshot : null
      });
    });
  }

  if (errors.length > 0) {
    return { valid: false, errors, script: null };
  }

  return {
    valid: true,
    errors: [],
    script: {
      id: raw.id.trim(),
      lang: raw.lang === 'it' ? 'it' : 'en',
      version: Number(raw.version) || 1,
      title: raw.title.trim(),
      defaults,
      steps
    }
  };
}

/**
 * Creates the initial runtime state for a validated tour script.
 */
export function createTourState(script, options = {}) {
  const maxBubbles = Math.max(
    1,
    Math.floor(toPositiveNumber(options.maxBubbles, script?.defaults?.maxBubbles ?? DEFAULT_TOUR_SETTINGS.maxBubbles))
  );
  const speed = normalizeSpeed(options.speed ?? 1);
  return {
    status: 'idle', // idle | running | paused | completed | stopped | error
    currentIndex: -1,
    totalSteps: Array.isArray(script?.steps) ? script.steps.length : 0,
    speed,
    maxBubbles,
    bubbles: []
  };
}

/**
 * Strict FIFO bubble queue push.
 * Marks existing active bubbles as "done", appends the new bubble as "active",
 * and evicts the oldest bubble(s) if length exceeds maxBubbles so the UI can
 * animate their fade-out.
 */
export function pushBubble(queue, bubble, maxBubbles = DEFAULT_TOUR_SETTINGS.maxBubbles) {
  const limit = Math.max(1, Math.floor(Number(maxBubbles) || DEFAULT_TOUR_SETTINGS.maxBubbles));
  const next = queue.map((item) =>
    item.status === 'active' ? { ...item, status: 'done' } : { ...item }
  );

  next.push({
    uid: bubble.uid,
    stepId: bubble.stepId || '',
    action: bubble.action || 'note',
    title: bubble.title || '',
    message: bubble.message || '',
    status: bubble.status || 'active'
  });

  const evicted = [];
  while (next.length > limit) {
    evicted.push(next.shift());
  }

  return { queue: next, evicted };
}

/**
 * Marks all active bubbles in a queue with a terminal status (e.g., "done", "error", "paused").
 */
export function updateActiveBubbleStatus(queue, nextStatus) {
  return queue.map((item) =>
    item.status === 'active' || item.status === 'paused'
      ? { ...item, status: nextStatus }
      : { ...item }
  );
}

/**
 * Scales a millisecond duration according to playback speed.
 */
export function scaleDelay(ms, speed = 1) {
  const base = Number(ms);
  if (!Number.isFinite(base) || base <= 0) return 0;
  const s = normalizeSpeed(speed);
  return Math.max(0, Math.round(base / s));
}

/**
 * Computes the inter-step pause duration after an action finishes.
 */
export function computeStepDelay(step, defaults = DEFAULT_TOUR_SETTINGS, speed = 1) {
  const rawMs = (step && typeof step.waitAfterMs === 'number' && step.waitAfterMs >= 0)
    ? step.waitAfterMs
    : toPositiveNumber(defaults?.stepDelayMs, DEFAULT_TOUR_SETTINGS.stepDelayMs);
  return scaleDelay(rawMs, speed);
}

export function normalizeSpeed(speed) {
  const n = Number(speed);
  if (!Number.isFinite(n) || n <= 0) return 1;
  return n;
}

export const TOUR_I18N = Object.freeze({
  en: {
    defaultTitle: 'Guided Tour',
    ready: 'Ready',
    stepOf: (n, total) => `Step ${n} / ${total}`,
    stateProtected: 'State protected',
    pause: '⏸ Pause',
    resume: '▶ Resume',
    step: '⏭ Step',
    stop: '⏹ Stop',
    restore: '↺ Restore original session',
    settings: '⚙ Connection',
    retry: '↻ Retry',
    shortcuts: 'Space: Pause · Esc: Stop',
    stoppedTitle: 'Tour stopped',
    stoppedMsg: 'Your original session in localStorage is untouched. Click "Restore original session" or reload the page to go back.',
    loadErrorTitle: 'Failed to load tour',
    runtimeErrorTitle: 'Tour stopped due to error',
    modelNotReadyTitle: 'Model not ready',
    modelNotReadyMsg: (reason) => `${reason}. Check the inference server, then click Resume or Stop.`,
    actions: { note: 'Info', click: 'Click', type: 'Type', setValue: 'Set', select: 'Select', wait: 'Wait' },
    preflight: {
      noUrlTitle: 'Server not configured',
      noUrlMsg: 'Enter a valid Base URL in Connection settings before starting the tour.',
      disconnectedTitle: 'Inference server disconnected',
      disconnectedMsg: 'The LLM server is currently disconnected. Start it or check Connection settings, then retry.',
      errorTitle: 'Inference server error',
      errorMsg: 'The connection to the inference server is in an error state. Check Connection settings and retry.',
      noModelTitle: 'No model selected',
      noModelMsg: 'Select an active model from the top-right Inference Server menu before starting the tour.',
      okTitle: 'Connection OK',
      okMsg: (model) => `Model ready: ${model}`
    }
  },
  it: {
    defaultTitle: 'Tour guidato',
    ready: 'Pronto',
    stepOf: (n, total) => `Step ${n} / ${total}`,
    stateProtected: 'Stato protetto',
    pause: '⏸ Pausa',
    resume: '▶ Riprendi',
    step: '⏭ Avanti',
    stop: '⏹ Stop',
    restore: '↺ Ripristina sessione originale',
    settings: '⚙ Connessione',
    retry: '↻ Riprova',
    shortcuts: 'Spazio: Pausa · Esc: Stop',
    stoppedTitle: 'Tour interrotto',
    stoppedMsg: 'Lo stato originale in localStorage è rimasto intatto. Clicca "Ripristina sessione originale" o ricarica la pagina per tornare ai tuoi prompt.',
    loadErrorTitle: 'Errore caricamento tour',
    runtimeErrorTitle: 'Tour interrotto per errore',
    modelNotReadyTitle: 'Modello non pronto',
    modelNotReadyMsg: (reason) => `${reason}. Verifica il server di inferenza, poi premi Riprendi o Stop.`,
    actions: { note: 'Info', click: 'Click', type: 'Scrivi', setValue: 'Imposta', select: 'Seleziona', wait: 'Attendi' },
    preflight: {
      noUrlTitle: 'Server non configurato',
      noUrlMsg: 'Inserisci un Base URL valido nelle impostazioni di connessione prima di avviare il tour.',
      disconnectedTitle: 'Server di inferenza disconnesso',
      disconnectedMsg: 'Il server LLM risulta disconnesso. Avvialo o verifica le impostazioni di connessione e riprova.',
      errorTitle: 'Errore dal server di inferenza',
      errorMsg: 'La connessione al server di inferenza è in errore. Verifica le impostazioni e riprova.',
      noModelTitle: 'Nessun modello selezionato',
      noModelMsg: 'Seleziona un modello attivo dal menu in alto a destra (Inference Server) prima di avviare il tour.',
      okTitle: 'Connessione OK',
      okMsg: (model) => `Modello pronto: ${model}`
    }
  }
});

export function getTourStrings(lang = 'en') {
  return TOUR_I18N[lang === 'it' ? 'it' : 'en'];
}

const INVALID_HEADER_MODELS = new Set(['', 'connecting...', 'disconnected', 'select model']);
const DISCONNECTED_STATUSES = new Set(['disconnected', 'error', 'no model selected']);

/**
 * Evaluates whether the app is ready to run a guided tour by reading
 * the connection state already maintained by the UI (no duplicate network probe).
 * Returns { ok: boolean, title: string, message: string }.
 */
export function evaluatePreflight({ baseUrl, model, headerModelText, liveStatusText } = {}, lang = 'en') {
  const t = getTourStrings(lang).preflight;
  const cleanUrl = typeof baseUrl === 'string' ? baseUrl.trim() : '';
  if (!cleanUrl) {
    return { ok: false, title: t.noUrlTitle, message: t.noUrlMsg };
  }

  const cleanLive = typeof liveStatusText === 'string' ? liveStatusText.trim().toLowerCase() : '';
  const cleanHeader = typeof headerModelText === 'string' ? headerModelText.trim().toLowerCase() : '';
  if (cleanLive === 'disconnected' || cleanHeader === 'disconnected') {
    return { ok: false, title: t.disconnectedTitle, message: t.disconnectedMsg };
  }

  if (cleanLive === 'error') {
    return { ok: false, title: t.errorTitle, message: t.errorMsg };
  }

  const cleanModel = typeof model === 'string' ? model.trim() : '';
  if (!cleanModel || INVALID_HEADER_MODELS.has(cleanHeader) || DISCONNECTED_STATUSES.has(cleanLive)) {
    return { ok: false, title: t.noModelTitle, message: t.noModelMsg };
  }

  return { ok: true, title: t.okTitle, message: t.okMsg(cleanModel) };
}

function toPositiveNumber(value, fallback) {
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}
