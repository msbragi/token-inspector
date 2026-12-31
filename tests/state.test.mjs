import { test, describe } from 'node:test';
import assert from 'node:assert';
import { 
  createDefaultState, 
  appendToken, 
  undoToken, 
  syncManualReply, 
  resetSampling, 
  filterTokens,
  forkBranch,
  switchBranch,
  deleteBranch,
  loadState,
  saveState,
  clearState,
  setPersistenceEnabled,
  isPersistenceEnabled
} from '../web/static/js/state.js';

describe('State Module', () => {
  test('createDefaultState returns correct initial structure', () => {
    const state = createDefaultState();
    assert.strictEqual(state.input.mode, 'chat-prefill');
    assert.deepStrictEqual(state.sampling, { temperature: 1.0, topP: 1.0, minPA: 0.05, minPB: 0.005, thinking: 'default' });
    assert.strictEqual(state.filter.view, 'all');
  });

  test('appendToken updates replyTokens and assistantReply', () => {
    let state = createDefaultState();
    const initialLen = state.input.replyTokens.length;
    
    state = appendToken(state, ' world.');
    
    assert.strictEqual(state.input.replyTokens.length, initialLen + 1);
    assert.strictEqual(state.input.replyTokens[state.input.replyTokens.length - 1], ' world.');
    assert.ok(state.input.assistantReply.endsWith(' world.'));
  });

  test('undoToken removes last token and updates reply', () => {
    let state = createDefaultState();
    const initialReply = state.input.assistantReply;
    
    state = appendToken(state, ' extra');
    state = undoToken(state);
    
    assert.strictEqual(state.input.assistantReply, initialReply);
  });

  test('syncManualReply updates text and resets stack', () => {
    let state = createDefaultState();
    const manualText = 'Custom manual edit.';
    
    state = syncManualReply(state, manualText);
    
    assert.strictEqual(state.input.assistantReply, manualText);
    assert.deepStrictEqual(state.input.replyTokens, [manualText]);
  });

  test('resetSampling restores default sampling values', () => {
    let state = createDefaultState();
    state.sampling.temperature = 2.0;
    
    state = resetSampling(state);
    
    assert.strictEqual(state.sampling.temperature, 1.0);
    assert.strictEqual(state.sampling.minPA, 0.05);
  });

  describe('filterTokens', () => {
    const mockTokens = [
      { token: 'hello', afterA: 0.5, afterB: null },
      { token: 'world', afterA: 0.2, afterB: 0.3 },
      { token: 'foo', afterA: null, afterB: 0.1 }
    ];

    test('view "all" returns everything', () => {
      const result = filterTokens(mockTokens, { query: '', view: 'all' });
      assert.strictEqual(result.length, 3);
    });

    test('view "kept-a" filters by afterA presence', () => {
      const result = filterTokens(mockTokens, { query: '', view: 'kept-a' });
      assert.strictEqual(result.length, 2);
      assert.ok(result.every(t => t.afterA !== null));
    });

    test('view "diff-b-a" finds discrepancies', () => {
      const result = filterTokens(mockTokens, { query: '', view: 'diff-b-a' });
      // hello (A only), foo (B only)
      assert.strictEqual(result.length, 2);
    });

    test('query filters by token text', () => {
      const result = filterTokens(mockTokens, { query: 'ell', view: 'all' });
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0].token, 'hello');
    });
  });

  describe('Persistence (Mocked sessionStorage)', () => {
    let storage = {};
    const originalSessionStorage = globalThis.sessionStorage;

    test.beforeEach(() => {
      storage = {};
      globalThis.sessionStorage = {
        getItem: (k) => storage[k] || null,
        setItem: (k, v) => { storage[k] = v; },
        removeItem: (k) => { delete storage[k]; }
      };
    });

    test.afterEach(() => {
      globalThis.sessionStorage = originalSessionStorage;
    });

    test('saveState and loadState roundtrip excludes connection so config.json stays source of truth', () => {
      const state = createDefaultState();
      state.input.userPrompt = 'New prompt';
      state.connection.baseUrl = 'http://custom:9999/v1';
      
      saveState(state);
      const loaded = loadState();
      
      assert.strictEqual(loaded.input.userPrompt, 'New prompt');
      assert.strictEqual(loaded.connection, undefined);
    });

    test('clearState removes data', () => {
      saveState(createDefaultState());
      clearState();
      // loadState should return default if cleared
      const state = loadState();
      assert.strictEqual(state.input.userPrompt, 'Write the first line of a short story.');
    });

    test('loadState migrates legacy state without branches', () => {
      const legacyState = { input: { userPrompt: 'legacy' } };
      storage['token-inspector-session'] = JSON.stringify(legacyState);
      const loaded = loadState();
      assert.ok(Array.isArray(loaded.branches));
      assert.strictEqual(loaded.activeBranchId, null);
    });
  });

  describe('Branching (Phase 4A)', () => {
    test('forkBranch preserves Main and activates new branch', () => {
      let state = createDefaultState();
      const originalReply = state.input.assistantReply;
      const token = ' alternative';

      state = forkBranch(state, token);

      assert.strictEqual(state.branches.length, 2);
      assert.strictEqual(state.branches[0].id, 'main');
      assert.strictEqual(state.branches[0].assistantReply, originalReply);
      assert.strictEqual(state.activeBranchId, state.branches[1].id);
      assert.ok(state.input.assistantReply.endsWith(token));
    });

    test('forkBranch with atIndex truncates correctly', () => {
      let state = createDefaultState();
      state = appendToken(state, ' token2');
      const forked = forkBranch(state, ' new-end', 1);
      assert.strictEqual(forked.branches[1].replyTokens.length, 2);
      assert.strictEqual(forked.branches[1].replyTokens[1], ' new-end');
    });

    test('switchBranch saves active edits and restores target branch', () => {
      let state = createDefaultState();
      const originalReply = state.input.assistantReply;
      state = forkBranch(state, ' forked-text');
      const forkId = state.activeBranchId;
      state = appendToken(state, ' more');

      state = switchBranch(state, 'main');
      assert.strictEqual(state.activeBranchId, 'main');
      assert.strictEqual(state.input.assistantReply, originalReply);

      state = switchBranch(state, forkId);
      assert.strictEqual(state.activeBranchId, forkId);
      assert.ok(state.input.assistantReply.endsWith(' forked-text more'));
    });

    test('deleteBranch removes branch safely and always keeps at least 1 branch', () => {
      let state = createDefaultState();
      state = forkBranch(state, ' b2');
      const id2 = state.activeBranchId;

      state = deleteBranch(state, id2);
      assert.strictEqual(state.branches.length, 1);
      assert.strictEqual(state.activeBranchId, 'main');

      state = deleteBranch(state, 'main');
      assert.strictEqual(state.branches.length, 1);
      assert.strictEqual(state.activeBranchId, 'main');
    });

    test('forkBranch assigns unique increasing labels after deleting middle branch', () => {
      let state = createDefaultState();
      state = forkBranch(state, ' b1');
      const id1 = state.activeBranchId;
      state = forkBranch(state, ' b2');
      assert.deepStrictEqual(state.branches.map(b => b.label), ['Main', 'Branch 1', 'Branch 2']);

      state = deleteBranch(state, id1);
      state = forkBranch(state, ' b3');
      assert.deepStrictEqual(state.branches.map(b => b.label), ['Main', 'Branch 2', 'Branch 3']);
    });
  });

  test('setPersistenceEnabled pauses sessionStorage writes during guided tour', () => {
    const store = new Map();
    const prevStorage = globalThis.sessionStorage;
    globalThis.sessionStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k)
    };

    try {
      setPersistenceEnabled(true);
      assert.strictEqual(isPersistenceEnabled(), true);
      const original = createDefaultState();
      original.input.userPrompt = 'original prompt';
      saveState(original);

      setPersistenceEnabled(false);
      assert.strictEqual(isPersistenceEnabled(), false);
      const mutated = createDefaultState();
      mutated.input.userPrompt = 'tour prompt';
      saveState(mutated);

      const loaded = loadState();
      assert.strictEqual(loaded.input.userPrompt, 'original prompt');
    } finally {
      setPersistenceEnabled(true);
      globalThis.sessionStorage = prevStorage;
    }
  });
});