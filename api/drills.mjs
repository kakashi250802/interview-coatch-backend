// Drills: a deep multiple-choice bank of 60–100 questions per lesson topic, built in the background once a plan
// is ready, and stored as JSON in the private Storage bucket `drills` (drills/<plan id>/<topic id>.json).
//
// - Expertise topics (role, industry, organization, behavioral, communication) get professional-knowledge drills:
//   concepts, how and why, trade-offs, numbers and thresholds, edge cases, troubleshooting, judgement in situations
//   specific to the role.
// - Self-introduction, motivation and closing topics get no drills, except when the interview is in another
//   language than the learner's: then they get language drills (best phrasing, vocabulary, grammar, tone).
// Per topic: one syllabus call (8–10 areas), then a few calls of ~22 questions on separate areas, checked and
// de-duplicated; a top-up call when fewer than 60 are left.
import { config } from './config.mjs';
import { header, guard, languageName } from './plan-prompts.mjs';
import { similar, noTranslation } from './plan-schema.mjs';

export const BUCKET = 'drills';
export const TARGET = { min: 60, max: 100, perCall: 18 };

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v) => (Array.isArray(v) ? v : []);

const isIntro = (t) => /intro|yourself|about-me|self|bản-thân|gioi-thieu/i.test(`${t.id} ${t.name}`);

/** How a topic is drilled: 'expertise', 'language', or null (no drills). */
export function drillMode(topic, content) {
  const languagePractice = !noTranslation({ learner: content.language, interview: content.interviewLanguage });
  const soft = isIntro(topic) || topic.category === 'motivation' || topic.category === 'closing';
  if (!soft) return 'expertise';
  return languagePractice ? 'language' : null;
}

/** Topics in the order the roadmap teaches them, so the first lessons are ready first. */
export function drillTopics(content) {
  const order = [];
  for (const day of arr(content?.roadmap?.days)) for (const task of arr(day.tasks)) {
    const lesson = arr(content.lessons).find((l) => l.id === task.lesson);
    if (lesson && !order.includes(lesson.topic)) order.push(lesson.topic);
  }
  for (const l of arr(content?.lessons)) if (!order.includes(l.topic)) order.push(l.topic);
  return order.map((id) => arr(content.topics).find((t) => t.id === id)).filter(Boolean)
    .map((topic) => ({ topic, mode: drillMode(topic, content) })).filter((t) => t.mode);
}

const input = (content) => ({ kind: content.kind, language: content.language, interviewLanguage: content.interviewLanguage });
const briefData = (content) => {
  const b = content.brief ?? {};
  const text = (list) => arr(list).map((i) => i?.text ?? i).filter(Boolean);
  return { title: b.title, organization: b.organization, level: b.level, mustHave: text(b.mustHave), niceToHave: text(b.niceToHave),
           responsibilities: text(b.responsibilities), keywords: arr(b.keywords), gaps: text(b.gaps) };
};

const depth = `Depth: these drills train someone to survive an expert interviewer who keeps asking "why?" and "what if?".
- Test real professional knowledge, not common sense: precise concepts and definitions, how things work underneath, why a method is
  used, trade-offs between options, numbers / thresholds / formulas / metrics, standards and rules, tools, typical failures and how
  to diagnose them, edge cases, and the judgement a senior person would show in a concrete situation from this role.
- Levels: about 20% level 1 (recall a key fact or term), 40% level 2 (apply it to a case), 40% level 3 (analyse a tricky case,
  compare options, find the root cause, spot the flaw in a plan). Many prompts should be short realistic scenarios.
- Distractors are plausible: real misconceptions, half-right answers, steps in the wrong order, the junior answer. If common sense
  alone rules a wrong option out, replace it with a subtler one. Options are similar in length and style. Never "all of the above" /
  "none of the above", and never refer to options by letter or position (the app shuffles them).
- Be correct. Where the right answer depends on country, version or company policy, say which in the prompt. Do not invent facts
  about the organization beyond the description.
- Use the real professional terms the interviewer will use (explain a hard term inside the explanation).`;

const languageDepth = (c) => `These drills train the language of the answer, because the interview is in ${languageName(c.interviewLanguage)} and the
learner's own language is ${languageName(c.language)}. Test: the most natural phrasing for a sentence in this kind of answer, word choice
and collocations, grammar that learners get wrong (tense, articles, prepositions, word order), the right tone for an interview, linking
words, and fixing an unnatural sentence. Levels as for knowledge drills: 20% easy, 40% medium, 40% hard.`;

/** Step 1: the areas of a topic, so the question calls cover it widely without overlapping. */
export function syllabusPrompt(content, topic, mode) {
  return {
    system: `${header(input(content))}
Task: plan a deep multiple-choice drill of about ${TARGET.max} questions on ONE topic: ${topic.id} ("${topic.name}").
${mode === 'language' ? languageDepth(content) : depth}
Return {"areas":[{"name":string,"focus":[string]}]} with 8–10 areas that together cover the topic in depth for this description.
- name: 2–6 words. focus: 3–6 specific concepts, cases or skills to test in that area (the hardest and most asked first).
${guard}`,
    user: JSON.stringify({ kind: content.kind, brief: briefData(content), topic: { id: topic.id, name: topic.name, why: topic.why } }),
  };
}

/** Step 2: questions for some areas. `avoid` = prompts already written, to stay clear of. */
export function drillPrompt(content, topic, mode, areas, count, avoid = []) {
  const c = input(content);
  return {
    system: `${header(c)}
Task: write ${count} multiple-choice questions on the topic ${topic.id} ("${topic.name}"), ONLY on these areas: ${areas.map((a) => a.name).join('; ')}.
${mode === 'language' ? languageDepth(content) : depth}
Return {"items":[{"area":string,"level":1|2|3,"prompt":string,"options":[string],"answer":int,"right":string,"wrong":string}]}
- prompt and options in ${languageName(c.interviewLanguage)}. 4 options (3 only when a 4th would be silly). answer = index of the right option.
- right: 1–3 short sentences in the learner's language, ${languageName(c.language)}: why the answer is right and why the tempting wrong option is wrong.
- wrong: one short hint in ${languageName(c.language)} that points the way without giving the answer.
- Every question tests something different. Do not repeat or rephrase any of the "avoid" prompts.
${guard}`,
    user: JSON.stringify({ brief: briefData(content), topic: { id: topic.id, name: topic.name, why: topic.why }, areas, avoid }),
  };
}

/** A stable shuffle of 0..<n seeded by the text: models put the right answer in the same place far too often. */
export function shuffled(n, text) {
  let seed = 2166136261;
  for (const ch of text) seed = Math.imul(seed ^ ch.codePointAt(0), 16777619) >>> 0;
  const order = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i--) {
    seed = Math.imul(seed ^ (seed >>> 15), 2246822507) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

/** Valid, de-duplicated items (against `existing` too), with the options shuffled. */
export function checkDrillItems(list, existing = []) {
  const out = [];
  const raw = Array.isArray(list) ? list : arr(list?.items);
  for (const k of raw) {
    if (!k || typeof k !== 'object') continue;
    const prompt = str(k.prompt, 600);
    const options = arr(k.options).map((o) => str(o, 300)).filter(Boolean);
    const answer = Number(k.answer);
    if (!prompt || options.length < 3 || options.length > 5 || new Set(options).size !== options.length) continue;
    if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) continue;
    const right = str(k.right, 600); const wrong = str(k.wrong, 300);
    if (!right) continue;
    if ([...existing, ...out].some((e) => similar(e.prompt, prompt))) continue;
    const level = [1, 2, 3].includes(Number(k.level)) ? Number(k.level) : 2;
    const order = shuffled(options.length, prompt);
    out.push({ prompt, options: order.map((j) => options[j]), answer: order.indexOf(answer), right, wrong: wrong || right, level, area: str(k.area, 80) });
  }
  return out;
}

/** Splits areas into `n` groups, round-robin so each group mixes early (important) and later areas. */
export function groupAreas(areas, n) {
  const groups = Array.from({ length: n }, () => []);
  areas.forEach((a, i) => groups[i % n].push(a));
  return groups.filter((g) => g.length);
}

/** The whole bank for one topic. `ask(kind, messages)` is plan.mjs's LLM call ({parsed}). */
export async function buildTopicDrills(content, topic, mode, ask) {
  const call = async (prompt) => (await ask('drills', [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }])).parsed;
  let areas = [];
  try {
    const parsed = await call(syllabusPrompt(content, topic, mode));
    areas = arr(parsed?.areas).filter((a) => str(a?.name)).slice(0, 10).map((a) => ({ name: str(a.name, 80), focus: arr(a.focus).map((f) => str(f, 160)).filter(Boolean).slice(0, 6) }));
  } catch { /* fall back to the topic itself */ }
  if (areas.length < 3) areas = [{ name: topic.name, focus: [] }];
  const calls = Math.max(1, Math.round(90 / TARGET.perCall));
  const groups = groupAreas(areas, Math.min(calls, areas.length));
  const results = await Promise.all(groups.map((g) => call(drillPrompt(content, topic, mode, g, Math.ceil(90 / groups.length))).catch(() => null)));
  let items = [];
  for (const r of results) items.push(...checkDrillItems(r, items));
  for (let topUp = 0; topUp < 2 && items.length < TARGET.min; topUp++) {
    const r = await call(drillPrompt(content, topic, mode, areas, Math.min(40, TARGET.min - items.length + 10), items.map((i) => i.prompt).slice(-80))).catch(() => null);
    items.push(...checkDrillItems(r, items));
  }
  items = items.slice(0, TARGET.max);
  return items.map((item, i) => ({ id: `${topic.id}-d${i + 1}`, ...item }));
}

/** Storage of drill banks. `service` is server.mjs's Supabase service-role fetch. */
export function drillStore(service) {
  let ready = null;
  const ensureBucket = () => (ready ??= service('/storage/v1/bucket', {
    method: 'POST', body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 2_000_000, allowed_mime_types: ['application/json'] }),
  }).then(() => true, () => { ready = null; return false; }));
  const path = (planId, name) => `/storage/v1/object/${BUCKET}/${planId}/${name}.json`;
  return {
    async get(planId, name) {
      const r = await service(path(planId, name), { headers: { 'content-type': '' } }).catch(() => null);
      return r?.ok ? r.json().catch(() => null) : null;
    },
    async put(planId, name, value) {
      await ensureBucket();
      const r = await service(path(planId, name), { method: 'POST', headers: { 'x-upsert': 'true' }, body: JSON.stringify(value) }).catch(() => null);
      return Boolean(r?.ok);
    },
  };
}

/** A few prompts at a time through `ask` (used when no batch-aware `askMany` is given). */
function poolAskMany(ask, parallel = 6) {
  return async (prompts) => {
    const out = new Array(prompts.length).fill(null);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(parallel, prompts.length) }, async () => {
      while (next < prompts.length) {
        const i = next++;
        try { out[i] = (await ask('drills', [{ role: 'system', content: prompts[i].system }, { role: 'user', content: prompts[i].user }])).parsed; }
        catch { out[i] = null; }
      }
    }));
    return out;
  };
}

/**
 * Builds every topic's bank for a plan (skips banks already stored) and keeps an index
 * {status: 'building'|'ready', topics: {id: {mode, count}}} at drills/<plan>/index.json.
 * Work runs in rounds across all topics - syllabi, then questions, then top-ups - so each round can be a
 * single Message Batches request. `askMany(prompts)` returns parsed JSON (or null) per prompt.
 */
export async function buildPlanDrills(planId, content, { store, ask, askMany = poolAskMany(ask), log = () => {} }) {
  const todo = drillTopics(content);
  const index = (await store.get(planId, 'index')) ?? { topics: {} };
  index.status = 'building';
  for (const { topic, mode } of todo) index.topics[topic.id] ??= { mode, count: 0 };
  await store.put(planId, 'index', index);
  const queue = todo.filter(({ topic }) => !index.topics[topic.id].count);

  // Round 1: the areas of each topic.
  const syllabi = await askMany(queue.map(({ topic, mode }) => syllabusPrompt(content, topic, mode)));
  const work = queue.map(({ topic, mode }, i) => {
    let areas = arr(syllabi[i]?.areas).filter((a) => str(a?.name)).slice(0, 10)
      .map((a) => ({ name: str(a.name, 80), focus: arr(a.focus).map((f) => str(f, 160)).filter(Boolean).slice(0, 6) }));
    if (areas.length < 3) areas = [{ name: topic.name, focus: [] }];
    return { topic, mode, areas, items: [] };
  });

  // Round 2: questions, a few area groups per topic.
  const calls = Math.max(1, Math.round(90 / TARGET.perCall));
  const jobs = work.flatMap((w) => {
    const groups = groupAreas(w.areas, Math.min(calls, w.areas.length));
    return groups.map((g) => ({ w, prompt: drillPrompt(content, w.topic, w.mode, g, Math.ceil(90 / groups.length)) }));
  });
  const replies = await askMany(jobs.map((j) => j.prompt));
  jobs.forEach((j, i) => j.w.items.push(...checkDrillItems(replies[i], j.w.items)));

  // Rounds 3-4: top up topics still under the minimum.
  for (let round = 0; round < 2; round++) {
    const short = work.filter((w) => w.items.length < TARGET.min);
    if (!short.length) break;
    const more = await askMany(short.map((w) => drillPrompt(content, w.topic, w.mode, w.areas,
      Math.min(40, TARGET.min - w.items.length + 10), w.items.map((i) => i.prompt).slice(-80))));
    short.forEach((w, i) => w.items.push(...checkDrillItems(more[i], w.items)));
  }

  for (const w of work) {
    const items = w.items.slice(0, TARGET.max).map((item, i) => ({ id: `${w.topic.id}-d${i + 1}`, ...item }));
    log(`${w.topic.id}: ${items.length}`);
    if (!items.length) continue;
    await store.put(planId, w.topic.id, { topic: w.topic.id, mode: w.mode, items });
    index.topics[w.topic.id] = { mode: w.mode, count: items.length };
  }
  index.status = 'ready';
  await store.put(planId, 'index', index);
  return index;
}

export const drillsEnabled = () => Boolean(config.llmKey || config.anthropicKey);
