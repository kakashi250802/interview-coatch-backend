import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { drillMode, drillTopics, checkDrillItems, groupAreas, buildTopicDrills, buildPlanDrills } from './drills.mjs';

const sample = JSON.parse(readFileSync(new URL('./fixtures/sample-plan.json', import.meta.url), 'utf8'));
const content = sample.content ?? sample;

test('drillMode: expertise topics always; intro, motivation and closing only as language practice', () => {
  const intro = content.topics.find((t) => t.id === 'tell-me-about-yourself');
  const role = content.topics.find((t) => t.category === 'role');
  assert.equal(drillMode(role, content), 'expertise');
  assert.equal(drillMode(intro, content), 'language');                                 // vi learner, en interview
  assert.equal(drillMode(intro, { ...content, language: 'en' }), null);                // same language: skipped
  assert.equal(drillMode({ id: 'why-us', name: 'Why us', category: 'motivation' }, { ...content, language: 'en' }), null);
});

test('drillTopics follows the roadmap order and skips soft topics for native speakers', () => {
  const list = drillTopics({ ...content, language: 'en' });
  assert.ok(list.length >= 5);
  assert.ok(list.every((t) => t.mode === 'expertise'));
  assert.ok(!list.some((t) => /yourself|closing|motivation/.test(t.topic.id)));
});

const item = (prompt, answer = 1) => ({ prompt, options: ['a', 'b', 'c', 'd'], answer, right: 'vì…', wrong: 'gợi ý', level: 3, area: 'x' });

test('checkDrillItems drops broken and duplicate items', () => {
  const out = checkDrillItems({ items: [
    item('What does net revenue retention measure for a SaaS account base?'),
    item('What does net revenue retention measure for a SaaS account base'),            // near-duplicate
    { ...item('Bad answer index'), answer: 7 },
    { ...item('Too few options'), options: ['a', 'b'] },
    { ...item('No explanation'), right: '' },
    item('Which signal predicts churn earliest in a usage-based product?', 0),
  ] });
  assert.equal(out.length, 2);
});

test('groupAreas spreads areas across calls', () => {
  assert.deepEqual(groupAreas([1, 2, 3, 4, 5], 2), [[1, 3, 5], [2, 4]]);
  assert.deepEqual(groupAreas([1], 3), [[1]]);
});

test('buildTopicDrills reaches 60–100 items with a top-up and numbers them', async () => {
  let n = 0;
  const ask = async (_kind, messages) => {
    const system = messages[0].content;
    if (system.includes('"areas"')) return { parsed: { areas: Array.from({ length: 8 }, (_, i) => ({ name: `Area ${i}`, focus: ['x'] })) } };
    const count = Number(system.match(/write (\d+) multiple-choice/)[1]);
    return { parsed: { items: Array.from({ length: Math.min(count, 10) }, () => item(`Unique question ${n++} ${'abcdefghij'[n % 10]}${n * 7919}`, n % 4)) } };
  };
  const topic = content.topics.find((t) => t.category === 'role');
  const items = await buildTopicDrills(content, topic, 'expertise', ask);
  assert.ok(items.length >= 60 && items.length <= 100, `got ${items.length}`);
  assert.equal(items[0].id, `${topic.id}-d1`);
});

test('buildPlanDrills stores each bank and an index, and skips banks already built', async () => {
  const files = new Map();
  const store = { get: async (p, n) => files.get(`${p}/${n}`) ?? null, put: async (p, n, v) => { files.set(`${p}/${n}`, structuredClone(v)); return true; } };
  let calls = 0;
  const ask = async (_k, messages) => {
    calls++;
    if (messages[0].content.includes('"areas"')) return { parsed: { areas: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] } };
    return { parsed: { items: Array.from({ length: 30 }, (_, i) => item(`Q ${calls} ${i} ${calls * 1000 + i}`)) } };
  };
  const small = { ...content, language: 'en', topics: content.topics.slice(0, 4) };
  const index = await buildPlanDrills('p1', small, { store, ask, parallel: 2 });
  assert.equal(index.status, 'ready');
  const built = Object.entries(index.topics).filter(([, t]) => t.count > 0);
  assert.ok(built.length >= 1);
  for (const [id, t] of built) assert.equal(files.get(`p1/${id}`).items.length, t.count);
  const before = calls;
  await buildPlanDrills('p1', small, { store, ask });
  assert.equal(calls, before);
});

test('options are shuffled so right answers spread over positions, and the answer follows its option', () => {
  const raw = Array.from({ length: 200 }, (_, i) => ({ prompt: `Question about topic ${i} number ${i * 31}`, options: ['right', 'w1', 'w2', 'w3'], answer: 0, right: 'r', wrong: 'w' }));
  const out = checkDrillItems(raw);
  for (const k of out) assert.equal(k.options[k.answer], 'right');
  const spread = [0, 1, 2, 3].map((p) => out.filter((k) => k.answer === p).length);
  assert.ok(spread.every((n) => n > out.length * 0.15), JSON.stringify(spread));
});

test('buildPlanDrills runs in at most four rounds across all topics (one batch each)', async () => {
  const files = new Map();
  const store = { get: async (p, n) => files.get(`${p}/${n}`) ?? null, put: async (p, n, v) => { files.set(`${p}/${n}`, structuredClone(v)); return true; } };
  let rounds = 0; let n = 0;
  const askMany = async (prompts) => {
    rounds++;
    return prompts.map((p) => (p.system.includes('"areas"')
      ? { areas: [{ name: 'A' }, { name: 'B' }, { name: 'C' }, { name: 'D' }] }
      : { items: Array.from({ length: 20 }, () => item(`Question ${n++} about ${n * 7919} things`)) }));
  };
  const small = { ...content, language: 'en' };
  const index = await buildPlanDrills('p2', small, { store, askMany });
  assert.ok(rounds <= 4, `rounds ${rounds}`);
  const built = Object.values(index.topics).filter((t) => t.count >= 60);
  assert.ok(built.length >= 3);
});
