// ⑤ Roadmap scheduler (docs/plan-content.md, "Roadmap rules"). Pure and deterministic: the same inputs and
// seed always give the same roadmap. No AI involved.

export const MAX_DAYS = 60;
export const DEFAULT_DAYS = 21;
const MIN = { lesson: 4, practice: 2.5, review: 0.5, reviewMax: 5, mock: 8, rehearsal: 15, cheatsheet: 5, dayof: 3 };
const REVIEW_GAPS = [1, 3, 7];

const DAY_MS = 86_400_000;
const parseDay = (s) => (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) ? Date.parse(`${s}T00:00:00Z`) : null);
export const addDays = (s, n) => new Date(parseDay(s) + n * DAY_MS).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((parseDay(b) - parseDay(a)) / DAY_MS);

/**
 * How many days the plan has and where the interview falls.
 * `interviewIndex` is null when there is no date or it is more than 60 days away; `anchor` is the day the
 * final rules count back from (the interview, or the day after the plan ends).
 */
export function planDays(today, interviewDate) {
  const diff = parseDay(interviewDate) !== null && parseDay(today) !== null ? daysBetween(today, interviewDate) : null;
  if (diff === null || diff < 0) return { n: DEFAULT_DAYS, interviewIndex: null, anchor: DEFAULT_DAYS, sprint: false };
  if (diff + 1 > MAX_DAYS) return { n: MAX_DAYS, interviewIndex: null, anchor: MAX_DAYS, sprint: false };
  return { n: diff + 1, interviewIndex: diff, anchor: diff, sprint: diff < 3 };
}

/** mulberry32 */
export function rng(seed) {
  let a = (Number(seed) >>> 0) || 1;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A stable numeric seed from any string (plan id). */
export function seedFrom(text) {
  let h = 2166136261;
  for (const ch of String(text)) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  return h;
}

const practiceMinutes = (q) => Math.round(q * MIN.practice);
const rehearsalMinutes = (q) => Math.round(q * MIN.rehearsal / 6);
const mockMinutes = (q) => (q >= 3 ? MIN.mock : Math.round(q * MIN.mock / 3));

/** Stage ranges: Foundation ~30 %, Core ~40 %, Pressure ~20 %, Final the last 1–2 days. */
export function stagesFor(n, sprint) {
  const range = (from, count) => Array.from({ length: Math.max(0, count) }, (_, i) => from + i);
  if (sprint) return [{ id: 'sprint', title: 'Sprint', subtitle: 'Your most important topics, rehearsed every day', days: range(0, n) }];
  const final = n >= 7 ? 2 : 1;
  const rest = n - final;
  const foundation = Math.min(rest, Math.max(1, Math.round(n * 0.3)));
  const core = Math.min(rest - foundation, Math.max(1, Math.round(n * 0.4)));
  const pressure = rest - foundation - core;
  return [
    { id: 'foundation', title: 'Foundation', subtitle: 'Learn the key topics and how to structure answers', days: range(0, foundation) },
    { id: 'core', title: 'Core practice', subtitle: 'Practise every question and build your stories', days: range(foundation, core) },
    { id: 'pressure', title: 'Pressure & polish', subtitle: 'Mock interviews, follow-ups and tighter answers', days: range(foundation + core, pressure) },
    { id: 'final', title: 'Final', subtitle: 'Rehearse, review your cheat sheet and rest', days: range(rest, final) },
  ].filter((s) => s.days.length);
}

/**
 * Builds the Roadmap. Inputs: { today, interviewDate, minutesPerDay, topics, questions, lessons, seed }.
 */
export function buildRoadmap({ today, interviewDate = null, minutesPerDay = 15, topics, questions, lessons, seed = 1 }) {
  const budget = Math.max(5, Math.min(60, Math.round(minutesPerDay)));
  const hard = budget + 2;
  const random = rng(seed);
  const { n, interviewIndex, anchor, sprint } = planDays(today, interviewDate);
  const stages = stagesFor(n, sprint);
  const stageOf = (i) => stages.find((s) => s.days.includes(i)).id;

  const topicOrder = topics.map((t, i) => ({ ...t, i }))
    .sort((a, b) => b.priority - a.priority || a.mastery - b.mastery || a.i - b.i);
  const topicName = Object.fromEntries(topics.map((t) => [t.id, t.name]));
  const lessonFor = Object.fromEntries(lessons.map((l) => [l.topic, l]));
  const byTopic = {};
  questions.map((q, i) => ({ q, i })).sort((a, b) => a.q.difficulty - b.q.difficulty || a.i - b.i)
    .forEach(({ q }) => (byTopic[q.topic] ??= []).push(q));

  const lessonQueue = topicOrder.filter((t) => lessonFor[t.id]);
  const weak = topicOrder.filter((t) => lessonFor[t.id] && t.mastery < 60);
  const repeatQueue = weak.length ? weak : topicOrder.filter((t) => lessonFor[t.id] && t.priority === 3);
  let repeatAt = 0;
  const introducedTopics = [];
  const practised = [];                         // question ids in practice order
  const practisedSet = new Set();
  const used = new Set();                       // questions already in a mock or rehearsal
  const introduced = [];                        // per day: review items introduced that day
  const lastPracticeDay = Math.min(n - 1, anchor - 1);
  const unpractised = (ids) => ids.filter((q) => !practisedSet.has(q.id));

  const pick = (pool, count, distinctTopics = true) => {
    const shuffled = [...pool].map((q) => ({ q, r: random() })).sort((a, b) => a.r - b.r).map((x) => x.q);
    const fresh = shuffled.filter((q) => !used.has(q.id));
    const ordered = [...fresh, ...shuffled.filter((q) => used.has(q.id))];
    const out = []; const seen = new Set();
    for (const q of ordered) if (out.length < count && (!distinctTopics || !seen.has(q.topic))) { out.push(q); seen.add(q.topic); }
    for (const q of ordered) if (out.length < count && !out.includes(q)) out.push(q);
    out.forEach((q) => used.add(q.id));
    return out.map((q) => q.id);
  };
  const byId = Object.fromEntries(questions.map((q) => [q.id, q]));

  const rehearsalQuestions = (count) => {
    const out = [];
    for (let round = 0; out.length < count && round < 3; round++) {
      for (const t of topicOrder) {
        if (out.length >= count) break;
        const own = (byTopic[t.id] ?? []).filter((q) => !out.includes(q.id));
        const pool = own.filter((q) => practisedSet.has(q.id) && !used.has(q.id));
        const fallback = own.filter((q) => !used.has(q.id));
        const choice = (pool.length ? pool : fallback.length ? fallback : own);
        if (choice.length) out.push(choice[Math.floor(random() * choice.length)].id);
      }
    }
    out.forEach((id) => used.add(id));
    return out;
  };

  const days = [];
  for (let i = 0; i < n; i++) {
    const tasks = []; let spent = 0;
    const counts = {};
    const add = (task) => {
      counts[task.kind] = (counts[task.kind] ?? 0) + 1;
      tasks.push({ id: counts[task.kind] > 1 ? `${i}-${task.kind}-${counts[task.kind]}` : `${i}-${task.kind}`, ...task });
      spent += task.minutes;
    };
    const intro = { questions: [], quiz: [] };
    introduced[i] = intro;
    let titleHint = null; let lessonTopic = null;

    // 1. Fixed events.
    if (i === interviewIndex) { add({ kind: 'dayof', title: 'Interview day checklist', minutes: MIN.dayof, required: true }); titleHint = 'Interview day: you’re ready'; }
    if (i === anchor - 1 || (sprint && n === 1)) {
      if (spent + MIN.cheatsheet <= hard) add({ kind: 'cheatsheet', title: 'Read your cheat sheet', minutes: MIN.cheatsheet, required: true });
      titleHint ??= 'Final review with your cheat sheet';
    }
    if (i === anchor - 2 || sprint) {
      const max = sprint && budget < 25 ? 4 : 6;
      let q = Math.min(max, Math.floor((budget - spent) / MIN.practice));
      if (q < 2) q = Math.min(max, Math.floor((hard - spent) / MIN.practice));
      if (q >= 1 && spent + rehearsalMinutes(q) <= hard) {
        add({ kind: 'rehearsal', title: q >= 6 ? 'Full rehearsal' : 'Rehearsal', minutes: rehearsalMinutes(q), required: true, questions: rehearsalQuestions(q) });
        titleHint ??= sprint ? null : 'Full rehearsal';
      }
    }
    const mockDay = !sprint && i % 3 === 2 && i < anchor - 2 && stageOf(i) !== 'final' && practised.length > 0;
    if (mockDay) {
      // While topics are still waiting for their lesson, the mock shrinks so the lesson still fits.
      const room = budget - (!sprint && lessonQueue.length ? MIN.lesson : 0);
      let q = 3; while (q > 1 && spent + mockMinutes(q) > room) q--;
      if (spent + mockMinutes(q) <= hard) {
        add({ kind: 'mock', title: 'Mock interview', minutes: mockMinutes(q), required: true, questions: pick(practised.map((id) => byId[id]), q) });
        titleHint = 'Mock interview';
      }
    }

    // 2. Today's new lesson (sprint: only after practice, optional).
    const newLesson = () => {
      const t = lessonQueue.shift(); const l = lessonFor[t.id];
      introducedTopics.push(t.id); lessonTopic = t.id;
      intro.quiz.push(...l.quiz.map((k) => k.id));
      return l;
    };
    if (!sprint && lessonQueue.length && spent + MIN.lesson <= budget) {
      const l = newLesson();
      add({ kind: 'lesson', title: l.title, minutes: MIN.lesson, required: true, lesson: l.id });
    }

    // 3. Practice + review.
    if (i <= lastPracticeDay || sprint) {
      const pool = sprint
        ? topicOrder.filter((t) => t.priority === 3 || t === topicOrder[0]).flatMap((t) => unpractised(byTopic[t.id] ?? []))
        : [
          ...(lessonTopic ? unpractised(byTopic[lessonTopic] ?? []) : []),
          ...introducedTopics.filter((t) => t !== lessonTopic).flatMap((t) => unpractised(byTopic[t] ?? [])),
        ];
      const remaining = questions.length - practised.length;
      let slots = 0; for (let j = i; j <= lastPracticeDay; j++) if (j !== anchor - 2) slots++;
      const target = sprint ? 2 : Math.min(6, Math.max(1, Math.ceil(remaining / Math.max(1, slots))));

      // Due items, taken in turn from 1, 3 and 7 days ago so every gap is represented when the review is short.
      const lists = sprint ? [] : REVIEW_GAPS.filter((g) => i - g >= 0).map((g) => [...introduced[i - g].questions, ...introduced[i - g].quiz]);
      const due = [];
      for (let k = 0; lists.some((l) => k < l.length); k++) for (const l of lists) if (k < l.length && !due.includes(l[k])) due.push(l[k]);
      const reviewWant = Math.min(MIN.reviewMax, Math.ceil(due.length * MIN.review));

      let q = pool.length && spent + practiceMinutes(1) <= (sprint ? budget : hard) ? 1 : 0;
      let left = budget - spent - practiceMinutes(q);
      let r = Math.max(0, Math.min(reviewWant, 2, left)); left -= r;
      const grow = (limit) => { while (q < Math.min(limit, pool.length) && practiceMinutes(q + 1) - practiceMinutes(q) <= left) { left -= practiceMinutes(q + 1) - practiceMinutes(q); q++; } };
      grow(target);
      const more = Math.min(reviewWant - r, Math.max(0, left)); r += more; left -= more;
      grow(6);

      if (q > 0) {
        const ids = pool.slice(0, q).map((x) => x.id);
        ids.forEach((id) => { practisedSet.add(id); practised.push(id); });
        intro.questions.push(...ids);
        add({ kind: 'practice', title: q === 1 ? 'Practise 1 new question' : `Practise ${q} new questions`, minutes: practiceMinutes(q), required: true, questions: ids });
      }
      if (r > 0 && due.length) {
        const chosen = due.slice(0, Math.round(r / MIN.review));
        const qs = chosen.filter((id) => byId[id]); const quiz = chosen.filter((id) => !byId[id]);
        add({ kind: 'review', title: 'Quick review', minutes: Math.max(1, Math.ceil(chosen.length * MIN.review)), required: true,
          ...(qs.length ? { questions: qs } : {}), ...(quiz.length ? { quiz } : {}) });
      }
    }

    // 4. Optional lesson: sprint's top topic, or a weak topic once every topic has been covered.
    if (spent + MIN.lesson <= budget) {
      if (sprint && lessonQueue.length) {
        const l = newLesson();
        add({ kind: 'lesson', title: l.title, minutes: MIN.lesson, required: false, lesson: l.id });
      } else if (!sprint && !lessonQueue.length && repeatQueue.length && i <= lastPracticeDay && i !== interviewIndex) {
        const t = repeatQueue[repeatAt++ % repeatQueue.length]; const l = lessonFor[t.id];
        lessonTopic ??= t.id;
        add({ kind: 'lesson', title: `Revisit: ${l.title}`, minutes: MIN.lesson, required: false, lesson: l.id });
      }
    }

    const topicsOf = (kinds) => tasks.filter((t) => kinds.includes(t.kind)).flatMap((t) => t.questions.map((id) => byId[id].topic));
    let focus = [...new Set([lessonTopic, ...topicsOf(['practice'])].filter(Boolean))];
    if (!focus.length) focus = [...new Set(topicsOf(['rehearsal', 'mock']))];
    const mainLesson = tasks.find((t) => t.kind === 'lesson' && t.required);
    let title = titleHint;
    if (title === 'Mock interview' && mainLesson) title = `Mock interview + ${mainLesson.title}`;
    title ??= mainLesson?.title ?? (sprint ? `Sprint: ${topicName[topicOrder[0]?.id] ?? 'key questions'}` : focus.length ? `Practice: ${topicName[focus[0]]}` : 'Light review');
    days.push({ index: i, date: addDays(today, i), stage: stageOf(i), title, focus, minutes: spent, tasks });
  }

  const future = parseDay(interviewDate) !== null && daysBetween(today, interviewDate) >= 0;
  return { start: today, interviewDate: future ? interviewDate : null, minutesPerDay: budget, stages, days };
}

// Daily time ------------------------------------------------------------------------------------------------

/** The daily times a person can pick. */
export const MINUTE_OPTIONS = [10, 15, 20, 30, 45, 60];

/** Question ids that appear in practice, a mock interview or the rehearsal. */
export function practisedIds(roadmap) {
  const ids = new Set();
  for (const day of roadmap.days) for (const t of day.tasks) {
    if (['practice', 'mock', 'rehearsal'].includes(t.kind)) for (const id of t.questions ?? []) ids.add(id);
  }
  return ids;
}

/**
 * How much of the plan each daily time covers, and the recommendation: the smallest time that practises every
 * question (when even 60 min can't, the smallest time reaching the best coverage).
 * Returns { recommendedMinutes, totalQuestions, timeOptions: [{ minutes, practised }] }.
 */
export function timeAdvice(args) {
  const totalQuestions = args.questions.length;
  const timeOptions = MINUTE_OPTIONS.map((minutes) => ({
    minutes, practised: practisedIds(buildRoadmap({ ...args, minutesPerDay: minutes })).size,
  }));
  const best = Math.max(...timeOptions.map((o) => o.practised));
  const target = best >= totalQuestions ? totalQuestions : best;
  const recommendedMinutes = timeOptions.find((o) => o.practised >= target).minutes;
  return { recommendedMinutes, totalQuestions, timeOptions };
}

/** Roadmap for `minutesPerDay` with the daily-time advice attached (contract: optional Roadmap fields). */
export function roadmapWithAdvice(args) {
  return { ...buildRoadmap(args), ...timeAdvice(args) };
}
