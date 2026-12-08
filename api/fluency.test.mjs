import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fluency } from './fluency.mjs';

test('counts fillers, long pauses and words per minute', () => {
  const words = [{ w: 'Um', start: 0, end: 0.4 }, { w: 'I', start: 0.5, end: 0.6 }, { w: 'led', start: 3, end: 3.3 }, { w: 'it', start: 3.4, end: 6 }];
  assert.deepEqual(fluency(words), { wpm: 40, fillers: 1, longPauses: 1 });
});

test('empty input is zero', () => assert.deepEqual(fluency([]), { wpm: 0, fillers: 0, longPauses: 0 }));
