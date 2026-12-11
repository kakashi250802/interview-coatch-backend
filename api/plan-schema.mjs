// Validators for PlanContent v1 (docs/plan-content.md). No dependencies.
// Each `check*` normalizes what is safe to fix (trim, clamp, drop extras, force empty translations for
// people who already speak the interview language) and returns { value, errors }. Errors are short readable strings that are sent back to
// the model in a repair attempt, so they name the path and what is wrong.

export const KINDS = ['job', 'internship', 'scholarship', 'admission', 'competition', 'visa', 'other'];
export const TOPIC_CATEGORIES = ['behavioral', 'role', 'industry', 'motivation', 'organization', 'communication', 'closing'];
export const QUESTION_TYPES = ['behavioral', 'situational', 'technical', 'motivation', 'organization', 'closing', 'pitch'];
export const TASK_KINDS = ['lesson', 'practice', 'review', 'mock', 'rehearsal', 'cheatsheet', 'dayof'];

export const isEnglish = (language) => /^en\b/i.test(String(language ?? 'en'));

const LANG_TAG = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/;
export const validLanguage = (v) => typeof v === 'string' && LANG_TAG.test(v);

/** Language + script, enough to tell whether two tags read the same: "zh-TW" → "zh-hant", "en-GB" → "en". */
export function baseLanguage(tag) {
  const parts = String(tag ?? 'en').toLowerCase().split('-');
  if (parts[0] === 'zh') return parts.some((x) => ['hant', 'tw', 'hk', 'mo'].includes(x)) ? 'zh-hant' : 'zh-hans';
  return parts[0];
}
export const sameLanguage = (a, b) => baseLanguage(a) === baseLanguage(b);

/**
 * Languages of a plan: `interview` is what questions, answers and phrases are in (from the description);
 * `learner` is the person's own language, used for translations and explanations. A plain string means
 * learner = that string, interview = English (PlanContent before interviewLanguage existed).
 */
export function languages(x) {
  if (x && typeof x === 'object') return { learner: x.learner ?? x.language ?? 'en', interview: x.interview ?? x.interviewLanguage ?? 'en' };
  return { learner: x ?? 'en', interview: 'en' };
}
/** True when translations are not needed: the person already speaks the interview language. */
export const noTranslation = (x) => { const l = languages(x); return sameLanguage(l.learner, l.interview); };

/** Cheap guess of the language of a text from its script, used when the app sends none. */
export function guessLanguage(text) {
  const t = String(text ?? '').slice(0, 4000);
  const count = (re) => (t.match(re) ?? []).length;
  const letters = Math.max(1, count(/\p{L}/gu));
  const share = (re) => count(re) / letters;
  if (share(/[\u3040-\u30ff]/g) > 0.05) return 'ja';
  if (share(/[\uac00-\ud7af]/g) > 0.2) return 'ko';
  if (share(/\p{Script=Han}/gu) > 0.3) return /[們這個說為來時們會]/.test(t) ? 'zh-Hant' : 'zh-Hans';
  if (share(/\p{Script=Thai}/gu) > 0.3) return 'th';
  if (share(/\p{Script=Cyrillic}/gu) > 0.3) return 'ru';
  if (share(/\p{Script=Arabic}/gu) > 0.3) return 'ar';
  if (share(/\p{Script=Devanagari}/gu) > 0.3) return 'hi';
  if (share(/[ăâđêôơưạảấầẩẫậắằẳẵặẹẻẽếềểễệỉịọỏốồổỗộớờởỡợụủứừửữựỳỵỷỹ]/gi) > 0.03) return 'vi';
  return 'en';
}

const str = (v, max = 2000) => (typeof v === 'string' ? v.trim().replace(/\s+\n/g, '\n').slice(0, max) : '');
const int = (v, lo, hi, fallback) => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};
const arr = (v) => (Array.isArray(v) ? v : []);

export function slug(text) {
  return String(text ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 48);
}

/** Context shared by all checks: whether translations are wanted. `language` is a tag or { learner, interview }. */
function ctx(language) {
  const en = noTranslation(language);
  return { en, tr: (v, max) => (en ? '' : str(v, max)) };
}

function items(list, c, path, errors, { min = 0, max = 12, need = true } = {}) {
  const out = arr(list).map((it) => (typeof it === 'string' ? { text: it, translation: '' } : it))
    .filter((it) => it && str(it.text))
    .slice(0, max)
    .map((it) => ({ text: str(it.text, 400), translation: c.tr(it.translation, 600) }));
  if (need && out.length < min) errors.push(`${path}: needs at least ${min} items of {text, translation}`);
  if (!c.en) out.forEach((it, i) => { if (!it.translation) errors.push(`${path}[${i}].translation is empty`); });
  return out;
}

// ① Brief -------------------------------------------------------------------------------------------
export function checkBrief(x, language) {
  const c = ctx(language); const errors = [];
  if (!x || typeof x !== 'object') return { value: null, errors: ['brief must be an object'] };
  const value = {
    title: str(x.title, 160),
    organization: str(x.organization, 160) || null,
    level: str(x.level, 80) || null,
    summary: str(x.summary, 800),
    summaryTranslation: c.tr(x.summaryTranslation, 1200),
    mustHave: items(x.mustHave, c, 'mustHave', errors, { min: 2, max: 8 }),
    niceToHave: items(x.niceToHave, c, 'niceToHave', errors, { max: 6, need: false }),
    responsibilities: items(x.responsibilities, c, 'responsibilities', errors, { min: 1, max: 8 }),
    culture: items(x.culture, c, 'culture', errors, { max: 6, need: false }),
    rounds: arr(x.rounds).filter((r) => r && str(r.name)).slice(0, 6).map((r) => ({
      name: str(r.name, 80), what: str(r.what, 400), whatTranslation: c.tr(r.whatTranslation, 600),
    })),
    keywords: [...new Set(arr(x.keywords).map((k) => str(k, 40)).filter(Boolean))].slice(0, 16),
    strengths: items(x.strengths, c, 'strengths', errors, { max: 6, need: false }),
    gaps: arr(x.gaps).filter((g) => g && str(g.text)).slice(0, 6).map((g) => ({
      text: str(g.text, 200), advice: str(g.advice, 500), adviceTranslation: c.tr(g.adviceTranslation, 800),
    })),
  };
  if (!value.title) errors.push('title is required');
  if (!value.summary) errors.push('summary is required');
  if (!c.en && !value.summaryTranslation) errors.push('summaryTranslation is empty');
  if (!value.rounds.length) errors.push('rounds: needs at least 1 {name, what, whatTranslation}');
  return { value, errors };
}

// ② Topics ------------------------------------------------------------------------------------------
export function checkTopics(list, language, { hasAssessment = false } = {}) {
  const c = ctx(language); const errors = [];
  const raw = Array.isArray(list) ? list : arr(list?.topics);
  const seen = new Set(); const out = [];
  raw.forEach((t, i) => {
    if (!t || typeof t !== 'object') return;
    let id = slug(t.id || t.name);
    if (!id) return errors.push(`topics[${i}]: id/name missing`);
    while (seen.has(id)) id = `${id}-2`;
    seen.add(id);
    const category = TOPIC_CATEGORIES.includes(t.category) ? t.category : null;
    if (!category) errors.push(`topics[${i}].category "${t.category}" must be one of ${TOPIC_CATEGORIES.join(', ')}`);
    const topic = {
      id, name: str(t.name, 80), nameTranslation: c.tr(t.nameTranslation, 120), category: category ?? 'role',
      priority: int(t.priority, 1, 3, 2), mastery: hasAssessment ? int(t.mastery, 0, 100, 40) : int(t.mastery ?? 40, 0, 100, 40),
      why: str(t.why, 400), whyTranslation: c.tr(t.whyTranslation, 600),
    };
    if (!topic.name) errors.push(`topics[${i}].name is required`);
    if (!c.en && !topic.nameTranslation) errors.push(`topics[${i}].nameTranslation is empty`);
    out.push(topic);
  });
  // Too many: keep the most important.
  const value = out.length > 12 ? [...out].sort((a, b) => b.priority - a.priority).slice(0, 12) : out;
  if (value.length < 8) errors.push(`need 8–12 topics, got ${value.length}`);
  return { value, errors };
}

// ③ Questions ---------------------------------------------------------------------------------------
// Scripts written without spaces between words (Chinese, Japanese, Thai, Lao, Khmer, Burmese).
const NO_SPACE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}\p{Script=Lao}\p{Script=Khmer}\p{Script=Myanmar}]/gu;
/** About how many words a text holds in any language: 2.5 characters count as one word where there are no spaces. */
export function wordCount(t) {
  const text = String(t ?? '');
  const dense = (text.match(NO_SPACE) ?? []).length;
  const spaced = text.replace(NO_SPACE, ' ').split(/\s+/).filter((w) => /\p{L}|\p{N}/u.test(w)).length;
  return spaced + Math.round(dense / 2.5);
}
/** Words for comparing two questions; character pairs stand in for words where there are no spaces. */
const words = (t) => {
  const text = String(t).toLowerCase();
  const out = new Set(text.replace(NO_SPACE, ' ').replace(/[^\p{L}\p{N} ]/gu, ' ').split(/\s+/).filter((w) => w.length > 2));
  const dense = text.match(NO_SPACE) ?? [];
  for (let i = 0; i + 1 < dense.length; i++) out.add(dense[i] + dense[i + 1]);
  return out;
};
export function similar(a, b) {
  const x = words(a); const y = words(b);
  if (!x.size || !y.size) return a.trim().toLowerCase() === b.trim().toLowerCase();
  let both = 0; for (const w of x) if (y.has(w)) both++;
  return both / (x.size + y.size - both) >= 0.8;
}

function steps(list, c, path, errors) {
  const out = arr(list).filter((s) => s && str(s.label)).slice(0, 6).map((s) => ({
    label: str(s.label, 40), hint: str(s.hint, 300), hintTranslation: c.tr(s.hintTranslation, 500),
  }));
  if (out.length < 2) errors.push(`${path}.framework: needs 2–6 steps of {label, hint, hintTranslation}`);
  return out;
}

/**
 * Questions from one or more batches. Unknown topics and near-duplicates are dropped (not errors); ids are
 * reassigned "q1"… from `firstId`. `min` is the fewest usable questions this batch must yield.
 */
export function checkQuestions(list, language, topicIds, { min = 1, firstId = 1, existing = [] } = {}) {
  const c = ctx(language); const errors = []; const value = [];
  const topics = new Set(topicIds);
  const raw = Array.isArray(list) ? list : arr(list?.questions);
  const texts = existing.map((q) => q.text);
  raw.forEach((q, i) => {
    if (!q || typeof q !== 'object') return;
    const text = str(q.text, 400);
    if (!text || !topics.has(q.topic)) return;                     // unknown topic → drop
    if (texts.some((t) => similar(t, text))) return;               // near-duplicate → drop
    const e = [];
    const type = QUESTION_TYPES.includes(q.type) ? q.type : null;
    if (!type) e.push(`questions[${i}].type "${q.type}" must be one of ${QUESTION_TYPES.join(', ')}`);
    const sample = str(q.sample, 1400);
    const n = wordCount(sample);
    if (n < 30) e.push(`questions[${i}].sample is too short (${n} words, want 60–120)`);
    const question = {
      id: '', topic: q.topic, type: type ?? 'behavioral', difficulty: int(q.difficulty, 1, 3, 2), text,
      translation: c.tr(q.translation, 600),
      lookingFor: items(q.lookingFor, c, `questions[${i}].lookingFor`, e, { min: 1, max: 3 }),
      framework: steps(q.framework, c, `questions[${i}]`, e),
      sample,
      followUps: arr(q.followUps).map((f) => str(f, 300)).filter(Boolean).slice(0, 3),
    };
    if (!c.en && !question.translation) e.push(`questions[${i}].translation is empty`);
    if (!question.followUps.length) e.push(`questions[${i}].followUps: needs 1–3`);
    if (e.length) return errors.push(...e);
    texts.push(text);
    value.push(question);
  });
  value.forEach((q, i) => { q.id = `q${firstId + i}`; });
  if (value.length < min) errors.push(`need at least ${min} valid questions for topics ${topicIds.join(', ')}, got ${value.length}`);
  return { value, errors: errors.slice(0, 30) };
}

/** One diagram the app draws (flow / compare / bars / formula), or null when it is not well formed. */
export function checkVisual(v) {
  if (!v || typeof v !== 'object') return null;
  const title = str(v.title, 120);
  switch (v.type) {
    case 'flow': {
      const steps = arr(v.steps).map((x) => ({ label: str(x?.label, 60), detail: str(x?.detail, 200) })).filter((x) => x.label).slice(0, 6);
      return steps.length >= 3 ? { type: 'flow', title, steps, loop: v.loop === true } : null;
    }
    case 'compare': {
      const columns = arr(v.columns).map((c) => str(c, 40)).filter(Boolean).slice(0, 2);
      const rows = arr(v.rows).map((r) => ({ label: str(r?.label, 60), values: arr(r?.values).map((x) => str(x, 140)).slice(0, 2) }))
        .filter((r) => r.label && r.values.length === 2).slice(0, 6);
      return columns.length === 2 && rows.length >= 2 ? { type: 'compare', title, columns, rows } : null;
    }
    case 'bars': {
      const items = arr(v.items).map((x) => ({ label: str(x?.label, 40), value: Number(x?.value) }))
        .filter((x) => x.label && Number.isFinite(x.value)).slice(0, 7);
      return items.length >= 2 ? { type: 'bars', title, unit: str(v.unit, 20), items, note: str(v.note, 200) } : null;
    }
    case 'formula': {
      const expression = str(v.expression, 200);
      return expression ? { type: 'formula', title, expression, example: str(v.example, 400) } : null;
    }
    default: return null;
  }
}

// ④ Lessons + cheat sheet ---------------------------------------------------------------------------
export function checkLessons(list, language, topicIds) {
  const c = ctx(language); const errors = []; const value = [];
  const raw = Array.isArray(list) ? list : arr(list?.lessons);
  const want = new Set(topicIds); const done = new Set();
  raw.forEach((l, i) => {
    if (!l || typeof l !== 'object' || !want.has(l.topic) || done.has(l.topic)) return;
    const e = []; const id = `l-${l.topic}`;
    const quiz = arr(l.quiz).filter((k) => k && str(k.prompt)).slice(0, 3).map((k, j) => {
      const options = arr(k.options).map((o) => str(o, 200)).filter(Boolean).slice(0, 4);
      const answer = Number(k.answer);
      if (options.length < 3) e.push(`lessons[${i}].quiz[${j}]: needs 3–4 options`);
      if (!Number.isInteger(answer) || answer < 0 || answer >= options.length) e.push(`lessons[${i}].quiz[${j}].answer must be an index into options`);
      const item = { id: `${id}-k${j + 1}`, prompt: str(k.prompt, 300), options, answer: Number.isInteger(answer) ? answer : 0,
        right: str(k.right, 400), wrong: str(k.wrong, 400) };
      if (!item.right || !item.wrong) e.push(`lessons[${i}].quiz[${j}]: right and wrong are required`);
      return item;
    });
    if (quiz.length < 2) e.push(`lessons[${i}].quiz: needs 2–3 items`);
    const points = items(l.points, c, `lessons[${i}].points`, e, { min: 2, max: 5 });
    arr(l.points).filter((it) => it && str(it.text)).slice(0, 5).forEach((it, j) => {
      if (!points[j]) return;
      points[j].title = str(it.title, 80);
      points[j].titleTranslation = c.tr(it.titleTranslation, 120);
      const weak = str(it.better?.weak, 300); const good = str(it.better?.good, 300);
      if (weak && good && weak !== good) points[j].better = { weak, good, why: str(it.better?.why, 300) };
    });
    const avoid = arr(l.avoid).filter((a) => a && str(a.say) && str(a.instead)).slice(0, 6)
      .map((a) => ({ say: str(a.say, 200), instead: str(a.instead, 240), why: str(a.why, 300) }));
    const answer = str(l.example?.answer, 1400);
    const parts = arr(l.example?.parts).filter((x) => x && str(x.text)).slice(0, 6)
      .map((x) => ({ point: Number.isInteger(Number(x.point)) ? Math.max(0, Math.min(points.length - 1, Number(x.point))) : 0, text: str(x.text, 600) }));
    const sentences = arr(l.spot?.sentences).map((x) => str(x, 300)).filter(Boolean).slice(0, 7);
    const wrong = Number(l.spot?.wrong);
    const spot = sentences.length >= 3 && Number.isInteger(wrong) && wrong >= 0 && wrong < sentences.length && str(l.spot?.fix)
      ? { sentences, wrong, fix: str(l.spot.fix, 300), why: str(l.spot?.why, 300) } : null;
    const recapLines = items(l.recap?.lines, c, `lessons[${i}].recap.lines`, [], { max: 3, need: false });
    const lesson = {
      id, topic: l.topic, title: str(l.title, 120), titleTranslation: c.tr(l.titleTranslation, 200),
      ...(l.hook && str(l.hook.text) ? { hook: { text: str(l.hook.text, 400), translation: c.tr(l.hook.translation, 600) } } : {}),
      points,
      ...(avoid.length ? { avoid } : {}),
      ...(spot ? { spot } : {}),
      ...(recapLines.length ? { recap: { lines: recapLines, memory: str(l.recap?.memory, 300) } } : {}),
      ...(checkVisual(l.visual) ? { visual: checkVisual(l.visual) } : {}),
      phrases: arr(l.phrases).filter((p) => p && str(p.en)).slice(0, 6).map((p) => ({ en: str(p.en, 200), translation: c.tr(p.translation, 300) })),
      mistakes: items(l.mistakes, c, `lessons[${i}].mistakes`, e, { min: 1, max: 3 }),
      example: { question: str(l.example?.question, 300), answer, ...(parts.length >= 2 ? { parts } : {}) },
      quiz,
    };
    if (!lesson.title) e.push(`lessons[${i}].title is required`);
    if (lesson.phrases.length < 3) e.push(`lessons[${i}].phrases: needs 4–6 {en, translation}`);
    if (!lesson.example.question || !lesson.example.answer) e.push(`lessons[${i}].example needs question and answer`);
    if (avoid.length < 3) e.push(`lessons[${i}].avoid: needs 4–6 {say, instead, why}`);
    if (points.filter((p) => p.title).length < points.length) e.push(`lessons[${i}].points[].title is required`);
    if (e.length) return errors.push(...e);
    done.add(l.topic); value.push(lesson);
  });
  const missing = topicIds.filter((t) => !done.has(t));
  if (missing.length) errors.push(`missing a valid lesson for topics: ${missing.join(', ')}`);
  return { value: topicIds.map((t) => value.find((l) => l.topic === t)).filter(Boolean), errors: errors.slice(0, 30) };
}

export function checkCheatSheet(x, language, questionIds) {
  const c = ctx(language); const errors = [];
  if (!x || typeof x !== 'object') return { value: null, errors: ['cheatSheet must be an object'] };
  const ids = new Set(questionIds);
  const value = {
    opening: str(x.opening, 1200),
    stories: arr(x.stories).filter((s) => s && str(s.title)).slice(0, 5).map((s) => ({
      title: str(s.title, 120), useFor: [...new Set(arr(s.useFor).filter((q) => ids.has(q)))],
    })),
    keyPoints: items(x.keyPoints, c, 'keyPoints', errors, { min: 2, max: 6 }),
    questionsToAsk: arr(x.questionsToAsk).map((q) => str(q, 300)).filter(Boolean).slice(0, 5),
    dayOf: items(x.dayOf, c, 'dayOf', errors, { min: 3, max: 8 }),
  };
  if (!value.opening) errors.push('opening is required');
  if (value.stories.length < 3) errors.push('stories: needs 3–5 {title, useFor: [question ids]}');
  value.stories.forEach((s, i) => { if (!s.useFor.length) errors.push(`stories[${i}].useFor must list existing question ids`); });
  if (value.questionsToAsk.length < 3) errors.push('questionsToAsk: needs 3–5');
  return { value, errors };
}

// Whole document (used for the fixture and as a last check before saving) ---------------------------
export function validatePlanContent(p) {
  const errors = [];
  if (!p || typeof p !== 'object') return ['content must be an object'];
  if (p.version !== 1) errors.push('version must be 1');
  if (!KINDS.includes(p.kind)) errors.push(`kind "${p.kind}" is not a Kind`);
  if (typeof p.language !== 'string' || !p.language) errors.push('language is required');
  if (p.interviewLanguage !== undefined && !validLanguage(p.interviewLanguage)) errors.push('interviewLanguage must be a BCP-47 tag');
  if (Number.isNaN(Date.parse(p.createdAt))) errors.push('createdAt must be an ISO date-time');
  const lang = { learner: p.language, interview: p.interviewLanguage ?? 'en' };
  const strict = (label, { errors: e }) => e.forEach((x) => errors.push(`${label}: ${x}`));
  strict('brief', checkBrief(p.brief, lang));
  strict('topics', checkTopics(p.topics, lang));
  const topicIds = arr(p.topics).map((t) => t.id);
  if (new Set(topicIds).size !== topicIds.length) errors.push('topics: ids must be unique');
  topicIds.forEach((id) => { if (slug(id) !== id) errors.push(`topics: id "${id}" must be a slug`); });
  const qs = arr(p.questions);
  const qc = checkQuestions(qs, lang, topicIds, { min: 40 });
  strict('questions', qc);
  if (qc.value.length !== qs.length) errors.push(`questions: ${qs.length - qc.value.length} invalid, duplicate or unknown-topic questions`);
  if (qs.length > 80) errors.push('questions: at most 80');
  qs.forEach((q, i) => { if (q.id !== `q${i + 1}`) errors.push(`questions[${i}].id must be "q${i + 1}"`); });
  strict('lessons', checkLessons(p.lessons, lang, topicIds));
  arr(p.lessons).forEach((l, i) => {
    if (l.id !== `l-${l.topic}`) errors.push(`lessons[${i}].id must be "l-${l.topic}"`);
    arr(l.quiz).forEach((k, j) => { if (k.id !== `${l.id}-k${j + 1}`) errors.push(`lessons[${i}].quiz[${j}].id must be "${l.id}-k${j + 1}"`); });
  });
  if (arr(p.lessons).length !== topicIds.length) errors.push('lessons: exactly one per topic');
  strict('cheatSheet', checkCheatSheet(p.cheatSheet, lang, qs.map((q) => q.id)));
  errors.push(...validateRoadmap(p.roadmap, p).map((e) => `roadmap: ${e}`));
  return errors;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export function validateRoadmap(r, plan) {
  const errors = [];
  if (!r || typeof r !== 'object') return ['missing'];
  if (!DAY.test(r.start)) errors.push('start must be YYYY-MM-DD');
  if (r.interviewDate !== null && !DAY.test(r.interviewDate)) errors.push('interviewDate must be YYYY-MM-DD or null');
  if (!Number.isInteger(r.minutesPerDay)) errors.push('minutesPerDay must be an integer');
  const days = arr(r.days);
  if (!days.length || days.length > 60) errors.push('days: 1–60');
  const questions = new Set(arr(plan?.questions).map((q) => q.id));
  const lessons = new Set(arr(plan?.lessons).map((l) => l.id));
  const quiz = new Set(arr(plan?.lessons).flatMap((l) => arr(l.quiz).map((k) => k.id)));
  const topics = new Set(arr(plan?.topics).map((t) => t.id));
  const stageIds = new Set(arr(r.stages).map((s) => s.id));
  const covered = arr(r.stages).flatMap((s) => s.days).sort((a, b) => a - b);
  if (covered.join() !== days.map((_, i) => i).join()) errors.push('stages must cover every day exactly once');
  const taskIds = new Set();
  days.forEach((d, i) => {
    if (d.index !== i) errors.push(`days[${i}].index must be ${i}`);
    if (!DAY.test(d.date)) errors.push(`days[${i}].date must be YYYY-MM-DD`);
    if (!stageIds.has(d.stage)) errors.push(`days[${i}].stage unknown`);
    if (!d.title) errors.push(`days[${i}].title is required`);
    arr(d.focus).forEach((t) => { if (!topics.has(t)) errors.push(`days[${i}].focus "${t}" is not a topic`); });
    if (!Number.isInteger(d.minutes) || d.minutes > r.minutesPerDay + 2) errors.push(`days[${i}].minutes ${d.minutes} over ${r.minutesPerDay}+2`);
    let sum = 0;
    arr(d.tasks).forEach((t) => {
      if (taskIds.has(t.id)) errors.push(`task id ${t.id} is not unique`);
      taskIds.add(t.id);
      if (!TASK_KINDS.includes(t.kind)) errors.push(`task ${t.id}: kind "${t.kind}"`);
      if (!t.id.startsWith(`${i}-${t.kind}`)) errors.push(`task ${t.id}: id must be "<day>-<kind>[-n]"`);
      if (!Number.isInteger(t.minutes) || t.minutes < 1) errors.push(`task ${t.id}: minutes`);
      if (typeof t.required !== 'boolean') errors.push(`task ${t.id}: required must be boolean`);
      if (t.kind === 'lesson' && !lessons.has(t.lesson)) errors.push(`task ${t.id}: lesson "${t.lesson}" missing`);
      arr(t.questions).forEach((q) => { if (!questions.has(q)) errors.push(`task ${t.id}: question "${q}" missing`); });
      arr(t.quiz).forEach((q) => { if (!quiz.has(q)) errors.push(`task ${t.id}: quiz "${q}" missing`); });
      sum += t.minutes;
    });
    if (sum !== d.minutes) errors.push(`days[${i}].minutes ${d.minutes} ≠ sum of tasks ${sum}`);
  });
  return errors;
}
