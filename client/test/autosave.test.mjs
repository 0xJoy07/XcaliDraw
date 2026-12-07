import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePatch } from '../src/lib/autosave.ts';

test('retry keeps newer elements and app state instead of restoring the failed snapshot', () => {
  const failed = { elements: [{ id: 'old' }], appState: { zoom: 1, scrollX: 10 } };
  const pending = { elements: [{ id: 'new' }], appState: { zoom: 2 } };
  assert.deepEqual(mergePatch(failed, pending), {
    elements: [{ id: 'new' }], appState: { zoom: 2, scrollX: 10 },
  });
});

test('a pan queued during a failed save still preserves unsaved drawing elements', () => {
  const elements = [{ id: 'drawing' }];
  assert.deepEqual(mergePatch({ elements }, { appState: { scrollX: 25 } }), {
    elements, appState: { scrollX: 25 },
  });
});
