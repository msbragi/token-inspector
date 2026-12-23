import { test, describe } from 'node:test';
import assert from 'node:assert';
import { 
  createDefaultState, 
  appendToken, 
  undoToken, 
  syncManualReply, 
  resetSampling, 
  filterTokens,
  loadState,
  saveState,
  clearState
} from '../web/static/js/state.js';

describe('State Module', () => {
  test('createDefaultState returns correct initial structure', () => {
    const state = createDefaultState();
    assert.strictEqual(state.input.mode, 'chat-prefill');
    assert.deepStrictEqual(state.sampling, { temperature: 1.0, topP: 1.0, minPA: 0.05, minPB: 0.005 });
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

  describe('Persistence (Mocked localStorage)', () => {
    let storage = {};
    const originalLocalStorage = globalThis.localStorage;

    test.beforeEach(() => {
      storage = {};
      globalThis.localStorage = {
        getItem: (k) => storage[k] || null,
        setItem: (k, v) => { storage[k] = v; },
        removeItem: (k) => { delete storage[k]; }
      };
    });

    test.afterEach(() => {
      globalThis.localStorage = originalLocalStorage;
    });

    test('saveState and loadState roundtrip', () => {
      const state = createDefaultState();
      state.input.userPrompt = 'New prompt';
      
      saveState(state);
      const loaded = loadState();
      
      assert.strictEqual(loaded.input.userPrompt, 'New prompt');
    });

    test('clearState removes data', () => {
      saveState(createDefaultState());
      clearState();
      // loadState should return default if cleared
      const state = loadState();
      assert.strictEqual(state.input.userPrompt, 'Write the first line of a short story.');
    });
  });
});