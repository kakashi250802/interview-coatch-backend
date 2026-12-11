// Daily review: a 10–15 minute reading per lesson topic, and "deep dive" questions on the points a learner
// missed or was unsure of in today's quiz.
//
// - Readings are built in the background after the drill banks (one Batches request for all topics) and on
//   demand when one is missing; stored next to the banks as drills/<plan>/reading-<topic>.json.
// - Deep dives are built while the learner waits (about 30 questions in three parallel calls), never stored on
//   the server: the app keeps them for the day.
import { header, guard, languageName } from './plan-prompts.mjs';
import { checkDrillItems, drillTopics } from './drills.mjs';
import { similar, checkVisual } from './plan-schema.mjs';

export const READING = { minWords: 1600, maxWords: 2400, wordsPerMinute: 200 };
export const DEEP = { count: 30, maxWeak: 12, calls: 3 };

const str = (v, max = 4000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v) => (Array.isArray(v) ? v : []);
const input = (content) => ({ kind: content.kind, language: content.language, interviewLanguage: content.interviewLanguage });
const briefData = (content) => {
  const b = content.brief ?? {};
  const text = (list) => arr(list).map((i) => i?.text ?? i).filter(Boolean);
  return { title: b.title, organization: b.organization, level: b.level, mustHave: text(b.mustHave), responsibilities: text(b.responsibilities), keywords: arr(b.keywords) };
};

// Readings -----------------------------------------------------------------------------------------------------
/** The prompt for one topic's reading. `areas` = the drill bank's areas, so the reading covers what the quiz asks. */
export function readingPrompt(content, topic, mode, areas = []) {
  const c = input(content);
  const learner = languageName(c.language);
  const interview = languageName(c.interviewLanguage);
  const what = mode === 'language'
    ? `how to say it well in ${interview}: natural phrasing for this kind of answer, key vocabulary and collocations, grammar learners get
wrong, tone, linking words, with many short example sentences in ${interview}`
    : `the professional knowledge an expert interviewer will probe: precise concepts, how things work underneath, why each method is used,
trade-offs, numbers / thresholds / formulas / metrics, standards, tools, typical failures and how to diagnose them, edge cases, and how
a senior person decides in concrete situations from this role`;
  return {
    system: `${header(c)}
Task: write a study reading of ${READING.minWords}–${READING.maxWords} words (10–15 minutes) on ONE topic: ${topic.id} ("${topic.name}").
It teaches ${what}.
- Written in ${learner}, like a clear chapter by an experienced practitioner. Keep professional terms in ${interview} the way the
  interviewer will say them, with the ${learner} meaning the first time.${c.language === c.interviewLanguage ? '' : ' Example sentences the learner could say in the interview are in ' + interview + '.'}
- Go deep, not wide: explain the why behind each point, show a worked example or a short realistic case in most sections, name the
  common misconception and correct it. No filler, no motivational talk, no generic interview tips.
- Be correct. Where an answer depends on country, version or company policy, say so. Do not invent facts about the organization.
- Cover these areas (the learner's quiz is built from them): ${areas.length ? areas.join('; ') : 'choose the 5–7 most important ones'}.
Return {"title":string,"intro":string,"sections":[{"heading":string,"body":string,"example":string,"visual":Visual|null}],"takeaways":[string],"terms":[{"term":string,"meaning":string}]}
Visual = one of
 {"type":"flow","title":string,"steps":[{"label":string,"detail":string}],"loop":bool}     a process, decision path or cycle (3-6 steps)
 {"type":"compare","title":string,"columns":[string,string],"rows":[{"label":string,"values":[string,string]}]}   two things side by side (3-6 rows)
 {"type":"bars","title":string,"unit":string,"items":[{"label":string,"value":number}],"note":string}   numbers to compare (3-7 bars)
 {"type":"formula","title":string,"expression":string,"example":string}   a formula and a worked calculation
- visual: give 3-5 sections a visual that makes the point easier to see and remember (the steps of a process, two options side by
  side, how numbers compare, a formula with a worked calculation); null for the rest. Short labels in ${learner} (professional
  terms in ${interview}). Numbers in bars are realistic examples; say so in note (e.g. "Example figures").
- intro: 2–3 sentences on why this matters in this interview. sections: 5–8; body: 150–350 words, paragraphs separated by a blank
  line, lists as lines starting with "- "; example: a worked example, mini case or model sentence (may be "").
- takeaways: 5–8 one-sentence points to remember. terms: 6–12 key terms with a one-line meaning in ${learner}.
${guard}`,
    user: JSON.stringify({ kind: content.kind, brief: briefData(content), topic: { id: topic.id, name: topic.name, why: topic.why } }),
  };
}

const words = (s) => (s.match(/[\p{L}\p{N}]+/gu)?.length ?? 0) || Math.ceil(s.length / 2);   // CJK: ~2 characters a word

/** A valid reading or null, with its minutes worked out from the length. */
export function checkReading(raw, topicId) {
  if (!raw || typeof raw !== 'object') return null;
  const sections = arr(raw.sections).map((s) => {
    const visual = checkVisual(s?.visual);
    return { heading: str(s?.heading, 160), body: str(s?.body, 6000), example: str(s?.example, 2000), ...(visual ? { visual } : {}) };
  })
    .filter((s) => s.heading && s.body.length > 80).slice(0, 10);
  if (sections.length < 3) return null;
  const reading = {
    topic: topicId, title: str(raw.title, 160) || sections[0].heading, intro: str(raw.intro, 1200), sections,
    takeaways: arr(raw.takeaways).map((t) => str(t, 400)).filter(Boolean).slice(0, 10),
    terms: arr(raw.terms).map((t) => ({ term: str(t?.term, 120), meaning: str(t?.meaning, 400) })).filter((t) => t.term && t.meaning).slice(0, 14),
  };
  const all = [reading.intro, ...sections.flatMap((s) => [s.heading, s.body, s.example]), ...reading.takeaways].join(' ');
  reading.minutes = Math.max(5, Math.min(20, Math.round(words(all) / READING.wordsPerMinute)));
  return reading;
}

const areasOf = (bank) => [...new Set(arr(bank?.items).map((i) => i.area).filter(Boolean))].slice(0, 10);

/** Readings for every drilled topic of a plan that has none yet. `askMany(prompts)` → parsed JSON or null each. */
export async function buildPlanReadings(planId, content, { store, askMany, log = () => {} }) {
  const todo = [];
  for (const { topic, mode } of drillTopics(content)) {
    if (await store.get(planId, `reading-${topic.id}`)) continue;
    todo.push({ topic, mode, areas: areasOf(await store.get(planId, topic.id)) });
  }
  if (!todo.length) return 0;
  const replies = await askMany(todo.map((t) => readingPrompt(content, t.topic, t.mode, t.areas)));
  let made = 0;
  for (const [i, t] of todo.entries()) {
    const reading = checkReading(replies[i], t.topic.id);
    log(`reading ${t.topic.id}: ${reading ? `${reading.minutes} min` : 'failed'}`);
    if (reading && await store.put(planId, `reading-${t.topic.id}`, reading)) made++;
  }
  return made;
}

/** One topic's reading, built now (on demand). */
export async function buildReading(planId, content, topicId, { store, ask }) {
  const entry = drillTopics(content).find((t) => t.topic.id === topicId);
  if (!entry) return null;
  const prompt = readingPrompt(content, entry.topic, entry.mode, areasOf(await store.get(planId, topicId)));
  const { parsed } = await ask('reading', [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }]);
  const reading = checkReading(parsed, topicId);
  if (reading) await store.put(planId, `reading-${topicId}`, reading);
  return reading;
}

// Deep dive ----------------------------------------------------------------------------------------------------
/** Checks the app's list of weak points: [{topic, prompt, options, answer, picked (null = skipped), unsure}]. */
export function parseWeak(body, content) {
  const topics = new Set(arr(content?.topics).map((t) => t.id));
  const weak = arr(body?.weak).map((w) => {
    const options = arr(w?.options).map((o) => str(o, 300)).filter(Boolean).slice(0, 5);
    const answer = Number(w?.answer); const picked = w?.picked == null ? null : Number(w.picked);
    return { topic: str(w?.topic, 60), prompt: str(w?.prompt, 600), options, right: options[answer] ?? '',
             chose: picked != null && options[picked] && picked !== answer ? options[picked] : null, unsure: Boolean(w?.unsure) };
  }).filter((w) => w.prompt && w.right && topics.has(w.topic));
  return weak.slice(0, DEEP.maxWeak);
}

export function deepDivePrompt(content, weak, count, avoid = []) {
  const c = input(content);
  const names = Object.fromEntries(arr(content.topics).map((t) => [t.id, t.name]));
  return {
    system: `${header(c)}
Task: the learner just got these quiz questions wrong, skipped them, or answered right but said they were unsure. Find the exact
concept or distinction behind each one and write ${count} new multiple-choice questions that drill into it until it is solid.
- For each weak point: first the underlying concept (what it is, why), then the exact distinction they confused (the option they chose
  vs the right one), then applying it to new realistic cases, then a harder twist (edge case, reversed framing, "what goes wrong if…").
  Spread the questions over all the weak points; never repeat or reword the original question.
- Distractors are the same misconception in new forms, half-right answers and the junior answer. Similar length; never "all/none of
  the above"; never refer to options by letter or position.
- Be correct; where it depends on country, version or policy, say which in the prompt.
Return {"concepts":[{"name":string,"explain":string}],"items":[{"point":int,"area":string,"level":1|2|3,"prompt":string,"options":[string],"answer":int,"right":string,"wrong":string}]}
- concepts: one per weak point: name (2–6 words) and explain (2–4 sentences in ${languageName(c.language)}: the key idea and why the tempting answer is wrong).
- point = the n of the weak point it drills; area = that concept's name. prompt and options in ${languageName(c.interviewLanguage)}. 4 options. answer = index of the right option.
- right: 1–3 short sentences in ${languageName(c.language)}: why it is right and why the tempting wrong option is wrong.
- wrong: one short hint in ${languageName(c.language)} that points the way without giving the answer.
${guard}`,
    user: JSON.stringify({ brief: briefData(content), weak: weak.map((w, n) => ({ n, topic: names[w.topic] ?? w.topic, question: w.prompt, options: w.options, rightAnswer: w.right, theyChose: w.chose, unsureButRight: w.unsure && !w.chose })), avoid }),
  };
}

/** About `DEEP.count` questions on the weak points, in parallel calls on separate groups of them. */
export async function buildDeepDive(content, weak, { ask, count = DEEP.count, day = '' }) {
  const n = Math.max(1, Math.min(DEEP.calls, weak.length));
  const groups = Array.from({ length: n }, () => []);
  weak.forEach((w, i) => groups[i % n].push(w));
  const per = Math.ceil((count + 4) / n);    // a few spare: some fail the checks
  const replies = await Promise.all(groups.map((g) => {
    const p = deepDivePrompt(content, g, per);
    return ask('deepdive', [{ role: 'system', content: p.system }, { role: 'user', content: p.user }]).then((r) => r.parsed, () => null);
  }));
  const originals = weak.map((w) => ({ prompt: w.prompt }));
  const concepts = []; let items = [];
  replies.forEach((r, g) => {
    for (const k of arr(r?.concepts)) {
      const name = str(k?.name, 80); const explain = str(k?.explain, 800);
      if (name && explain && !concepts.some((x) => similar(x.name, name))) concepts.push({ name, explain });
    }
    const raw = arr(r?.items);
    const checked = checkDrillItems(raw, [...originals, ...items]);
    // checkDrillItems keeps order and drops bad ones: match each kept item back to its raw entry by prompt.
    items.push(...checked.map((it) => {
      const point = Number(raw.find((k) => str(k?.prompt, 600) === it.prompt)?.point);
      return { ...it, topic: (groups[g][point] ?? groups[g][0]).topic };
    }));
  });
  if (!items.length) return null;
  items = items.slice(0, count).map((it, i) => ({ id: `dd-${day}-${i + 1}`, ...it }));
  return { concepts, items };
}
