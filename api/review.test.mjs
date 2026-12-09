import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkReading, readingPrompt, parseWeak, buildDeepDive, buildPlanReadings } from './review.mjs';

const sample = JSON.parse(readFileSync(new URL('./fixtures/sample-plan.json', import.meta.url)));
const content = sample.content ?? sample;
const topic = content.topics.find((t) => t.id === 'churn-retention');
const para = 'Churn là tỷ lệ khách hàng rời bỏ trong một kỳ. '.repeat(20);

test('checkReading keeps valid sections and works out the minutes', () => {
  const raw = { title: 'Churn', intro: 'Vì sao quan trọng.', takeaways: ['Một', ''], terms: [{ term: 'GRR', meaning: 'Gross revenue retention' }, { term: 'x' }],
    sections: Array.from({ length: 6 }, (_, i) => ({ heading: `Phần ${i + 1}`, body: para.repeat(2), example: 'Ví dụ' })).concat([{ heading: 'Ngắn', body: 'ngắn' }]) };
  const r = checkReading(raw, 'churn-retention');
  assert.equal(r.sections.length, 6);
  assert.deepEqual(r.takeaways, ['Một']);
  assert.equal(r.terms.length, 1);
  assert.ok(r.minutes >= 10 && r.minutes <= 20, `minutes ${r.minutes}`);
  assert.equal(checkReading({ sections: [{ heading: 'a', body: para }] }, 'x'), null);
});

test('readingPrompt names the learner language and the bank areas', () => {
  const p = readingPrompt(content, topic, 'expertise', ['Leading indicators', 'Save plays']);
  assert.match(p.system, /Vietnamese/);
  assert.match(p.system, /Leading indicators; Save plays/);
});

test('parseWeak keeps valid points of known topics, with what was chosen', () => {
  const weak = parseWeak({ weak: [
    { topic: 'churn-retention', prompt: 'Q1', options: ['a', 'b', 'c', 'd'], answer: 2, picked: 0 },
    { topic: 'churn-retention', prompt: 'Q2', options: ['a', 'b', 'c', 'd'], answer: 1, picked: 1, unsure: true },
    { topic: 'nope', prompt: 'Q3', options: ['a', 'b'], answer: 0 },
  ] }, content);
  assert.equal(weak.length, 2);
  assert.equal(weak[0].chose, 'a');
  assert.equal(weak[0].right, 'c');
  assert.equal(weak[1].chose, null);
});

test('buildDeepDive asks per group, checks items and tags their topic', async () => {
  const weak = parseWeak({ weak: [
    { topic: 'churn-retention', prompt: 'What is GRR?', options: ['a', 'b', 'c', 'd'], answer: 0, picked: 1 },
    { topic: 'health-metrics', prompt: 'Best leading indicator?', options: ['a', 'b', 'c', 'd'], answer: 3, picked: null },
  ] }, content);
  let calls = 0;
  const ask = async (kind, messages) => {
    calls++;
    const user = JSON.parse(messages[1].content);
    const items = Array.from({ length: 16 }, (_, i) => ({ point: 0, area: 'X', level: 2, prompt: `${['alpha','bravo','charlie','delta','echo','foxtrot','golf','hotel','india','juliet','kilo','lima','mike','november','oscar','papa'][i]} ${['red','blue','green'][calls]} scenario number ${calls * 100 + i}`,
      options: [`right ${i}`, `w1 ${i}`, `w2 ${i}`, `w3 ${i}`], answer: 0, right: 'vì', wrong: 'gợi ý' }));
    items.push({ prompt: 'bad', options: ['x'], answer: 0, right: 'r' });
    return { parsed: { concepts: [{ name: ["Gross retention", "Leading signals"][calls - 1], explain: 'Giải thích.' }], items } };
  };
  const r = await buildDeepDive(content, weak, { ask, day: '2026-12-09' });
  assert.equal(calls, 2);
  assert.equal(r.items.length, 30);
  assert.equal(r.concepts.length, 2);
  assert.ok(r.items.every((i) => ['churn-retention', 'health-metrics'].includes(i.topic)));
  assert.ok(r.items.some((i) => i.topic === 'health-metrics'));
  assert.equal(r.items[0].id, 'dd-2026-12-09-1');
});

test('buildPlanReadings writes the readings that are missing', async () => {
  const stored = new Map([['p/reading-churn-retention', { topic: 'churn-retention' }]]);
  const store = { get: async (p, n) => stored.get(`${p}/${n}`) ?? null, put: async (p, n, v) => { stored.set(`${p}/${n}`, v); return true; } };
  let asked = 0;
  const askMany = async (prompts) => { asked = prompts.length; return prompts.map(() => ({ title: 'T', intro: 'i', sections: Array.from({ length: 5 }, (_, i) => ({ heading: `H${i}`, body: para })) })); };
  const made = await buildPlanReadings('p', content, { store, askMany });
  assert.ok(asked > 0);
  assert.equal(made, asked);
});
