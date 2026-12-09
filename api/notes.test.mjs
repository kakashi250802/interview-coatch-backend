import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parsePoints, checkNotes, buildNotes, notesPrompt } from './notes.mjs';
import { parseJSON } from './llm.mjs';

const sample = JSON.parse(readFileSync(new URL('./fixtures/sample-plan.json', import.meta.url)));
const content = sample.content ?? sample;

test('parsePoints names topics, drops empty and repeated points', () => {
  const points = parsePoints({ points: [
    { topic: 'churn-retention', point: 'NRR vs GRR', detail: 'mixed them up' },
    { topic: 'churn-retention', point: 'nrr vs grr' },
    { point: '' },
  ] }, content);
  assert.equal(points.length, 1);
  assert.equal(points[0].topic, 'Retention and churn');
});

test('checkNotes keeps only sources the search returned and renumbers the markers', () => {
  const raw = {
    title: 'T', intro: 'Intro [2].',
    points: [{ name: 'NRR', core: 'NRR counts expansion [1][3].', explain: 'GRR caps at 100% [2]. Made up [3].', keyPoints: ['k [2]'], example: '', remember: 'r', mistakes: [], sources: [1, 2, 3] }],
    recap: ['r [2]'],
    sources: [
      { n: 1, title: 'Fake', url: 'https://invented.example/x' },
      { n: 2, title: 'Real', publisher: 'P', url: 'https://www.real.example/nrr/' },
      { n: 3, title: 'Plain http', url: 'http://real.example/other' },
    ],
  };
  const notes = checkNotes(raw, ['https://real.example/nrr', 'http://real.example/other']);
  assert.equal(notes.sources.length, 1);
  assert.equal(notes.sources[0].n, 1);
  assert.equal(notes.points[0].core, 'NRR counts expansion.', 'markers of dropped sources go');
  assert.equal(notes.points[0].explain, 'GRR caps at 100% [1]. Made up.');
  assert.deepEqual(notes.points[0].sources, [1]);
  assert.equal(checkNotes(raw, []), null, 'no checked source → no sheet');
});

test('buildNotes sends the points and checks the reply', async () => {
  let sent;
  const search = async (messages) => {
    sent = messages;
    return { finish: 'stop', urls: ['https://a.example/p'], text: JSON.stringify({ title: 'T', points: [{ name: 'N', core: 'C [1]', explain: 'E [1]', sources: [1] }], sources: [{ n: 1, title: 'A', url: 'https://a.example/p' }] }) };
  };
  const { notes } = await buildNotes(content, [{ topic: '', point: 'NRR vs GRR', detail: '', question: '' }], { search, parse: parseJSON });
  assert.match(sent[1].content, /NRR vs GRR/);
  assert.match(notesPrompt(content, []).system, /Vietnamese/);
  assert.equal(notes.points[0].core, 'C [1]');
});
