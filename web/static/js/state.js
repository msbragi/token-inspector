/**
 * State & Persistence Module (Phase 4)
 * Manages application state and safe localStorage interactions.
 */

// Default State Factory
export function createDefaultState() {
  return {
    connection: {
      baseUrl: 'http://127.0.0.1:8080/v1',
      apiKey: '',
      model: '',
      topLogprobs: 20,
      useProxy: true
    },
    input: {
      mode: 'chat-prefill',
      userPrompt: 'Write the first line of a short story.',
      replyTokens: ['The old lighthouse was '],
      assistantReply: 'The old lighthouse was '
    },
    sampling: {
      temperature: 1.0,
      topP: 1.0,
      minPA: 0.05,
      minPB: 0.005,
      thinking: 'default'
    },
    continuations: {
      count: 4,
      maxNewTokens: 64,
      excludeThinkingFromMaxTokens: true,
      running: false,
      items: []
    },
    filter: {
      query: '',
      view: 'all'
    },
    branches: [],
    activeBranchId: null
  };
}

// Pure State Helpers

/**
 * Appends a token to the reply stack and updates the assistant reply string.
 */
export function appendToken(state, token) {
  if (!token) return state;
  
  const newState = JSON.parse(JSON.stringify(state)); // Deep copy for purity
  newState.input.replyTokens.push(token);
  newState.input.assistantReply += token;
  return newState;
}

/**
 * Removes the last token from the stack.
 */
export function undoToken(state) {
  const newState = JSON.parse(JSON.stringify(state));
  if (newState.input.replyTokens.length > 0) {
    newState.input.replyTokens.pop();
    // Reconstruct reply string from remaining tokens
    newState.input.assistantReply = newState.input.replyTokens.join('');
  }
  return newState;
}

/**
 * Syncs manual edits to the assistant reply and resets the token stack.
 */
export function syncManualReply(state, text) {
  const newState = JSON.parse(JSON.stringify(state));
  newState.input.assistantReply = text;
  // If text is non-empty, we treat it as a single "manual" token block 
  // or reset the stack to reflect this manual override.
  newState.input.replyTokens = text ? [text] : [];
  return newState;
}

/**
 * Resets sampling parameters to defaults.
 */
export function resetSampling(state) {
  const newState = JSON.parse(JSON.stringify(state));
  newState.sampling = {
    temperature: 1.0,
    topP: 1.0,
    minPA: 0.05,
    minPB: 0.005,
    thinking: 'default'
  };
  return newState;
}

/**
 * Filters tokens based on query and view settings.
 * Note: This helper assumes tokens might have 'afterA' and 'afterB' properties 
 * if they come from a sampling comparison.
 */
export function filterTokens(tokens, { query, view }) {
  return tokens.filter(token => {
    const tokenText = typeof token === 'string' ? token : (token.token || '');
    
    // Query search
    if (query && !tokenText.toLowerCase().includes(query.toLowerCase())) {
      return false;
    }

    // View filters
    switch (view) {
      case 'kept-a':
        return typeof token === 'object' && token.afterA !== null;
      case 'kept-b':
        return typeof token === 'object' && token.afterB !== null;
      case 'diff-b-a':
        // Simple diff logic: if it's kept in B but removed in A (or vice versa)
        if (typeof token !== 'object') return false;
        const keptA = token.afterA !== null;
        const keptB = token.afterB !== null;
        return keptA !== keptB;
      case 'all':
      default:
        return true;
    }
  });
}

// Persistence (sessionStorage safe wrapper — resets cleanly when browser/tab closes;
// server connection & defaults always come from config.json)

const STORAGE_KEY = 'token-inspector-session';
let persistenceEnabled = true;

function getSessionStore() {
  return typeof sessionStorage !== 'undefined' ? sessionStorage : null;
}

/**
 * Enables or disables writing state to sessionStorage (used by guided tours
 * so a page refresh always restores the user's original session).
 */
export function setPersistenceEnabled(enabled) {
  persistenceEnabled = Boolean(enabled);
}

/**
 * Returns whether state persistence to sessionStorage is currently enabled.
 */
export function isPersistenceEnabled() {
  return persistenceEnabled;
}

/**
 * Loads session state from sessionStorage or returns null if no session exists.
 */
export function loadSessionState() {
  try {
    const store = getSessionStore();
    const saved = store ? store.getItem(STORAGE_KEY) : null;
    if (saved) {
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed.branches)) parsed.branches = [];
      if (parsed.activeBranchId === undefined) parsed.activeBranchId = null;
      return parsed;
    }
  } catch (e) {
    console.warn('Failed to load state from sessionStorage:', e);
  }
  return null;
}

/**
 * Loads state from sessionStorage or returns a fresh default state.
 */
export function loadState() {
  const saved = loadSessionState();
  if (saved) return saved;
  return createDefaultState();
}

/**
 * Saves the current working state (excluding server connection) to sessionStorage.
 */
export function saveState(state) {
  if (!persistenceEnabled) return;
  try {
    const store = getSessionStore();
    if (!store) return;
    const { connection: _ignoredConnection, ...sessionData } = state || {};
    store.setItem(STORAGE_KEY, JSON.stringify(sessionData));
  } catch (e) {
    console.warn('Failed to save state to sessionStorage:', e);
  }
}

/**
 * Clears saved session state.
 */
export function clearState() {
  try {
    const store = getSessionStore();
    if (store) store.removeItem(STORAGE_KEY);
  } catch (e) {
    console.warn('Failed to clear state from sessionStorage:', e);
  }
}

// Pure Branching Helpers (Phase 4A)

function ensureMainBranch(state) {
  if (!Array.isArray(state.branches)) state.branches = [];
  const currentReply = state.input?.assistantReply || '';
  if (!Array.isArray(state.input.replyTokens) || state.input.replyTokens.join('') !== currentReply) {
    state.input.replyTokens = currentReply ? [currentReply] : [];
  }
  const mainIdx = state.branches.findIndex(b => b.id === 'main');
  if (mainIdx === -1) {
    state.branches.unshift({
      id: 'main',
      label: 'Main',
      replyTokens: [...state.input.replyTokens],
      assistantReply: currentReply
    });
  } else if (mainIdx > 0) {
    const [mainBranch] = state.branches.splice(mainIdx, 1);
    mainBranch.label = 'Main';
    state.branches.unshift(mainBranch);
  }
  if (!state.activeBranchId || !state.branches.some(b => b.id === state.activeBranchId)) {
    state.activeBranchId = 'main';
  }
}

function syncActiveBranchSnapshot(state) {
  if (!Array.isArray(state.branches) || !state.activeBranchId) return;
  const active = state.branches.find(b => b.id === state.activeBranchId);
  if (active) {
    active.replyTokens = [...state.input.replyTokens];
    active.assistantReply = state.input.assistantReply;
  }
}

/**
 * Forks a new branch from the current reply (or truncated at atIndex).
 * Always keeps "Main" at index 0 and numbers extra branches starting from Branch 1.
 */
export function forkBranch(state, token, atIndex = null) {
  const newState = JSON.parse(JSON.stringify(state));
  const hadBranches = Array.isArray(newState.branches) && newState.branches.length > 0;
  ensureMainBranch(newState);
  if (hadBranches) {
    syncActiveBranchSnapshot(newState);
  }

  let sourceTokens = [...newState.input.replyTokens];
  if (atIndex !== null && atIndex >= 0 && atIndex < sourceTokens.length) {
    sourceTokens = sourceTokens.slice(0, atIndex);
  }

  const maxBranchNum = newState.branches.reduce((max, b) => {
    const m = /^Branch\s+(\d+)$/.exec(b.label || '');
    return m ? Math.max(max, parseInt(m[1], 10)) : max;
  }, 0);

  const newBranchId = 'branch-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const newTokens = [...sourceTokens];
  if (token) newTokens.push(token);

  const newBranch = {
    id: newBranchId,
    label: `Branch ${maxBranchNum + 1}`,
    replyTokens: newTokens,
    assistantReply: newTokens.join('')
  };

  newState.branches.push(newBranch);
  newState.activeBranchId = newBranchId;
  newState.input.replyTokens = [...newBranch.replyTokens];
  newState.input.assistantReply = newBranch.assistantReply;

  return newState;
}

/**
 * Switches to a specific branch and updates main state.
 */
export function switchBranch(state, branchId) {
  const newState = JSON.parse(JSON.stringify(state));
  ensureMainBranch(newState);

  syncActiveBranchSnapshot(newState);

  const branch = newState.branches.find(b => b.id === branchId);
  if (branch) {
    newState.activeBranchId = branchId;
    newState.input.replyTokens = [...branch.replyTokens];
    newState.input.assistantReply = branch.assistantReply;
  }
  return newState;
}

/**
 * Deletes a branch safely. Main (index 0) cannot be deleted.
 */
export function deleteBranch(state, branchId) {
  const newState = JSON.parse(JSON.stringify(state));
  ensureMainBranch(newState);
  if (branchId === 'main' || newState.branches.length <= 1) {
    return newState;
  }

  syncActiveBranchSnapshot(newState);
  newState.branches = newState.branches.filter(b => b.id !== branchId);

  if (newState.activeBranchId === branchId || !newState.branches.find(b => b.id === newState.activeBranchId)) {
    const next = newState.branches[0];
    newState.activeBranchId = next.id;
    newState.input.replyTokens = [...next.replyTokens];
    newState.input.assistantReply = next.assistantReply;
  }

  return newState;
}