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
    }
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

/**
 * Loads state from localStorage or returns a fresh default state.
 */
export function loadState() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      return JSON.parse(saved);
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