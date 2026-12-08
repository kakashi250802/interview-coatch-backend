import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { groupBatches, findCuts, loudness, splitBatch, pathFor, normalize, planLines, prepareLines } from './speech.mjs';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();

/** Loudness frames (20 ms): `talk` seconds of speech-ish noise with `pause` seconds of silence between, plus short in-sentence pauses. */
function frames(segments, { pause = 0.8, inner = 0.2 } = {}) {
  const out = [0, 0, 0];
  segments.forEach((sec, i) => {
    const n = Math.round(sec / 0.02);
    for (let k = 0; k < n; k++) out.push(k === Math.floor(n / 2) ? 0 : 3000);
    for (let k = 0; k < Math.round(inner / 0.02) && sec > 2; k++) out.push(0);
    if (i < segments.length - 1) for (let k = 0; k < Math.round(pause / 0.02); k++) out.push(0);
  });
  return out.concat([0, 0, 0]);
}

test('groupBatches keeps batches under the limits and in order', () => {
  const lines = Array.from({ length: 20 }, (_, i) => `Question ${i}: ${'x'.repeat(80)}`);
  const batches = groupBatches(lines);
  assert.deepEqual(batches.flat(), lines);
  for (const b of batches) {
    assert.ok(b.length <= 8);
    assert.ok(b.join('\n\n[long pause]\n\n').length <= 900 || b.length === 1);
  }
  assert.deepEqual(groupBatches(['y'.repeat(2000), 'short']), [['y'.repeat(2000)], ['short']]);
});

test('findCuts splits at the separator pauses', () => {
  const lines = ['Tell me about yourself.', 'Why do you want this job here with us?', 'What is your biggest strength?'];
  const cuts = findCuts(frames([1.4, 2.4, 1.8]), lines);
  assert.equal(cuts.length, 3);
  assert.ok(cuts[0].end < cuts[1].start + 0.3 && cuts[1].end < cuts[2].start + 0.3);
});

test('findCuts refuses when the pauses do not stand out or pieces do not fit the text', () => {
  const lines = ['One.', 'Two two.', 'Three three three.'];
  assert.equal(findCuts(frames([1, 1, 1], { pause: 0.1 }), lines), null);              // no separator pauses
  assert.equal(findCuts(frames([0.4, 6, 0.4]), ['A long first line here.', 'x', 'Another long line.']), null); // lengths off
});

test('normalize and pathFor are stable per voice', () => {
  assert.equal(normalize('  Hi \n there '), 'Hi there');
  assert.equal(pathFor('Hi there', 'v1'), pathFor(' Hi  there', 'v1'));
  assert.notEqual(pathFor('Hi there', 'v1'), pathFor('Hi there', 'v2'));
});

test('planLines takes each question and its first follow-up once', () => {
  const lines = planLines({ questions: [{ text: 'Q1?', followUps: ['F1?', 'F2?'] }, { text: 'Q1?', followUps: [] }, { text: 'Q2?' }] });
  assert.deepEqual(lines, ['Q1?', 'F1?', 'Q2?']);
});

test('prepareLines batches missing lines and falls back to single lines', async () => {
  const stored = new Map([['cached line', Buffer.from('x')]]);
  const store = { has: async (t) => stored.has(t), put: async (t, a) => { stored.set(t, a); return true; } };
  const calls = [];
  const synth = async (input, { model }) => { calls.push({ input, model }); return Buffer.from(input); };
  let splits = 0;
  const split = async (_audio, batch) => (++splits === 1 ? null : batch.map((l) => Buffer.from(l)));   // first batch fails to cut
  const lines = ['cached line', ...Array.from({ length: 12 }, (_, i) => `Line number ${i} ${'y'.repeat(100)}`)];
  const stats = await prepareLines(lines, { store, logCall: () => {}, userId: 'u', synth, split, parallel: 1 });
  assert.equal(stats.cached, 1);
  assert.equal(stats.failed, 0);
  assert.equal(stats.batched + stats.single, 12);
  assert.ok(stats.single > 0 && stats.batched > 0);
  for (const l of lines) assert.ok(stored.has(l));
});

test('splitBatch cuts a real three-question recording', { skip: !hasFfmpeg && 'ffmpeg not installed' }, async () => {
  const mp3 = readFileSync(new URL('./fixtures/speech-batch-3.mp3', import.meta.url));
  const pieces = await splitBatch(mp3, ['Tell me about yourself.', 'Why do you want this job?', 'What is your biggest strength?']);
  assert.ok(pieces, 'recording should cut cleanly');
  assert.equal(pieces.length, 3);
  for (const p of pieces) assert.ok(p.length > 5_000);
  assert.ok(loudness);
});
