import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cutoff, classify, chunk, audioPathFilter } from './cleanup.mjs';

const now = new Date('2026-12-08T03:30:00Z');

test('cutoff is the given number of days before now', () => {
  assert.equal(cutoff(now, 30).toISOString(), '2026-11-08T03:30:00.000Z');
});

test('cutoff rejects zero, negative and missing days', () => {
  for (const days of [0, -1, NaN, undefined]) assert.throws(() => cutoff(now, days));
});

test('classify keeps only files older than the cutoff and returns sub-folders', () => {
  const before = cutoff(now, 30);
  const items = [
    { name: 'a.m4a', id: '1', created_at: '2026-11-01T00:00:00Z' },  // 37 days old
    { name: 'b.m4a', id: '2', created_at: '2026-11-08T03:30:00Z' },  // exactly 30 days: kept
    { name: 'c.m4a', id: '3', created_at: '2026-12-07T00:00:00Z' },  // new
    { name: 'd.m4a', id: '4', created_at: 'not a date' },            // unknown: kept
    { name: 'sub', id: null },
  ];
  assert.deepEqual(classify(items, 'u1/', before), { folders: ['u1/sub/'], expired: ['u1/a.m4a'], files: 4 });
});

test('root listing yields user folders', () => {
  const r = classify([{ name: 'u1', id: null }, { name: 'u2', id: null }], '', now);
  assert.deepEqual(r, { folders: ['u1/', 'u2/'], expired: [], files: 0 });
});

test('chunk splits into batches', () => {
  assert.deepEqual(chunk([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(chunk([], 100), []);
});

test('audio_path filter matches both spellings, quoted', () => {
  assert.equal(audioPathFilter(['u1/a.m4a']), 'in.("u1/a.m4a","recordings/u1/a.m4a")');
});
