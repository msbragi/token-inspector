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
      minPB: 0.005
    },
    continuations: {
      count: 4,
      maxNewTokens: 64,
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
    minPB: 0.005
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

// Persistence (localStorage safe wrapper)

const STORAGE_KEY = 'token-inspector-state';
let persistenceEnabled = true;

/**
 * Enables or disables writing state to localStorage (used by guided tours
 * so a page refresh always restores the user's original session).
 */
export function setPersistenceEnabled(enabled) {
  persistenceEnabled = Boolean(enabled);
}

/**
 * Returns whether state persistence to localStorage is currently enabled.
 */
export function isPersistenceEnabled() {
  return persistenceEnabled;
}

/**
 * Loads state from localStorage or returns a fresh default state.
 */
export function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (!Array.isArray(parsed.branches)) parsed.branches = [];
      if (parsed.activeBranchId === undefined) parsed.activeBranchId = null;
      return parsed;
    }
  } catch (e) {
    console.warn('Failed to load state from localStorage:', e);
  }
  return createDefaultState();
}

/**
 * Saves the current state to localStorage.
 */
export function saveState(state) {
  if (!persistenceEnabled) return;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch (e) {
    console.warn('Failed to save state to localStorage:', e);
  }
}

/**
 * Clears saved state.
 */
export function clearState() {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch (e) {
    console.warn('Failed to clear state from localStorage:', e);
  }
}

// Pure Branching Helpers (Phase 4A)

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
 * On the first fork, preserves the current reply as "Main" so the user can always switch back.
 */
export function forkBranch(state, token, atIndex = null) {
  const newState = JSON.parse(JSON.stringify(state));
  if (!Array.isArray(newState.branches)) newState.branches = [];

  if (newState.branches.length === 0) {
    newState.branches.push({
      id: 'main',
      label: 'Main',
      replyTokens: [...newState.input.replyTokens],
      assistantReply: newState.input.assistantReply
    });
    newState.activeBranchId = 'main';
  } else {
    syncActiveBranchSnapshot(newState);
  }

  let sourceTokens = [...newState.input.replyTokens];
  if (atIndex !== null && atIndex >= 0 && atIndex < sourceTokens.length) {
    sourceTokens = sourceTokens.slice(0, atIndex);
  }

  const newBranchId = 'branch-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
  const newTokens = [...sourceTokens];
  if (token) newTokens.push(token);

  const newBranch = {
    id: newBranchId,
    label: `Branch ${newState.branches.length + 1}`,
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
  if (!Array.isArray(newState.branches)) newState.branches = [];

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
 * Deletes a branch safely, always keeping at least 1 branch.
 */
export function deleteBranch(state, branchId) {
  const newState = JSON.parse(JSON.stringify(state));
  if (!Array.isArray(newState.branches) || newState.branches.length <= 1) {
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