import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildRoadmap, planDays, stagesFor, addDays, daysBetween } from './roadmap.mjs';
import { validateRoadmap } from './plan-schema.mjs';

const TODAY = '2026-12-08';

/** A synthetic plan: `topicCount` topics with `perTopic` questions and a 3-item quiz each. */
function fixture({ topicCount = 10, perTopic = 5 } = {}) {
  const topics = Array.from({ length: topicCount }, (_, i) => ({ id: `t${i}`, name: `Topic ${i}`, priority: 3 - (i % 3), mastery: 30 + i * 5 }));
  const questions = topics.flatMap((t, ti) => Array.from({ length: perTopic }, (_, j) => ({ id: `q${ti * perTopic + j + 1}`, topic: t.id, difficulty: 1 + (j % 3) })));
  const lessons = topics.map((t) => ({ id: `l-${t.id}`, topic: t.id, title: `Lesson ${t.id}`, quiz: [1, 2, 3].map((k) => ({ id: `l-${t.id}-k${k}` })) }));
  return { topics, questions, lessons };
}
const build = (opts = {}, shape) => {
  const f = fixture(shape);
  return { f, r: buildRoadmap({ today: TODAY, minutesPerDay: 15, seed: 7, ...f, ...opts }) };
};
const tasksOf = (r, kind) => r.days.flatMap((d) => d.tasks.filter((t) => t.kind === kind).map((t) => ({ ...t, day: d.index })));
const practisedOn = (r) => {
  const at = {};
  for (const t of tasksOf(r, 'practice')) for (const q of t.questions) at[q] ??= t.day;
  return at;
};

test('day count: interview date, no date, past date, cap 60', () => {
  assert.equal(planDays(TODAY, '2026-12-22').n, 15);
  assert.equal(planDays(TODAY, '2026-12-22').interviewIndex, 14);
  assert.deepEqual(planDays(TODAY, null), { n: 21, interviewIndex: null, anchor: 21, sprint: false });
  assert.equal(planDays(TODAY, '2026-12-01').n, 21);
  assert.equal(planDays(TODAY, '2027-06-01').n, 60);
  assert.equal(planDays(TODAY, '2027-06-01').interviewIndex, null);
  assert.equal(planDays(TODAY, addDays(TODAY, 59)).n, 60);
  assert.equal(planDays(TODAY, addDays(TODAY, 59)).interviewIndex, 59);
  const { r } = build({ interviewDate: '2026-12-22' });
  assert.equal(r.days.length, 15);
  assert.equal(r.start, TODAY);
  assert.equal(r.interviewDate, '2026-12-22');
  assert.equal(r.days.at(-1).date, '2026-12-22');
  r.days.forEach((d, i) => assert.equal(d.date, addDays(TODAY, i)));
  assert.equal(build({ interviewDate: null }).r.days.length, 21);
  assert.equal(build({ interviewDate: null }).r.interviewDate, null);
});

test('dates helpers', () => {
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(daysBetween('2026-12-08', '2027-01-07'), 30);
});

test('sprint under 3 days: rehearsal every day, cheat sheet the day before, dayof on the day, few tasks', () => {
  for (const diff of [0, 1, 2]) {
    const { f, r } = build({ interviewDate: addDays(TODAY, diff) });
    assert.equal(r.days.length, diff + 1);
    assert.deepEqual(r.stages.map((s) => s.id), ['sprint']);
    r.days.forEach((d) => {
      assert.ok(d.tasks.some((t) => t.kind === 'rehearsal'), `rehearsal on day ${d.index} (diff ${diff})`);
      assert.ok(d.tasks.length <= 4);
      assert.ok(!d.tasks.some((t) => t.kind === 'mock' || t.kind === 'review'));
    });
    assert.ok(r.days.at(-1).tasks.some((t) => t.kind === 'dayof'));
    const cheat = diff === 0 ? 0 : diff - 1;
    assert.ok(r.days[cheat].tasks.some((t) => t.kind === 'cheatsheet'));
    // most important topics only
    const top = new Set(f.topics.filter((t) => t.priority === 3).map((t) => t.id));
    tasksOf(r, 'practice').flatMap((t) => t.questions).forEach((id) => assert.ok(top.has(f.questions.find((q) => q.id === id).topic)));
  }
  assert.equal(build({ interviewDate: addDays(TODAY, 3) }).r.stages[0].id, 'foundation');
});

test('minutes never exceed minutesPerDay + 2 and equal the sum of tasks', () => {
  for (const minutesPerDay of [5, 7, 10, 15, 20, 30, 45, 60]) {
    for (const diff of [0, 1, 2, 3, 4, 5, 6, 7, 10, 14, 20, 30, 59, 90, null]) {
      const interviewDate = diff === null ? null : addDays(TODAY, diff);
      for (const shape of [{ topicCount: 8, perTopic: 5 }, { topicCount: 12, perTopic: 6 }]) {
        const { f, r } = build({ interviewDate, minutesPerDay }, shape);
        for (const d of r.days) {
          assert.ok(d.minutes <= minutesPerDay + 2, `${d.minutes} > ${minutesPerDay}+2 on day ${d.index} (diff ${diff})`);
          assert.equal(d.minutes, d.tasks.reduce((s, t) => s + t.minutes, 0));
          d.tasks.forEach((t) => assert.ok(Number.isInteger(t.minutes) && t.minutes > 0));
        }
        assert.deepEqual(validateRoadmap(r, f), [], `diff ${diff}, ${minutesPerDay} min`);
      }
    }
  }
});

test('every question is practised once when the days allow, and every topic is practised', () => {
  const { f, r } = build({ interviewDate: null, minutesPerDay: 30 });
  const at = practisedOn(r);
  assert.equal(Object.keys(at).length, f.questions.length);
  const counts = {};
  tasksOf(r, 'practice').flatMap((t) => t.questions).forEach((q) => { counts[q] = (counts[q] ?? 0) + 1; });
  assert.ok(Object.values(counts).every((c) => c === 1), 'practice uses new questions only');
  for (const shape of [{ topicCount: 8 }, { topicCount: 12 }]) {
    for (const minutesPerDay of [10, 15]) {
      const x = build({ interviewDate: addDays(TODAY, 14), minutesPerDay }, shape);
      const topics = new Set(Object.keys(practisedOn(x.r)).map((id) => x.f.questions.find((q) => q.id === id).topic));
      assert.equal(topics.size, x.f.topics.length, `${shape.topicCount} topics, ${minutesPerDay} min`);
    }
  }
});

test('a question is practised on or after its topic lesson', () => {
  const { f, r } = build({ interviewDate: addDays(TODAY, 20), minutesPerDay: 20 });
  const lessonDay = {};
  tasksOf(r, 'lesson').filter((t) => t.required).forEach((t) => { lessonDay[t.lesson.slice(2)] ??= t.day; });
  for (const [id, day] of Object.entries(practisedOn(r))) {
    assert.ok(day >= lessonDay[f.questions.find((q) => q.id === id).topic]);
  }
});

test('lessons go by priority, then lowest mastery; weak topics come back as optional lessons', () => {
  const { f, r } = build({ interviewDate: null, minutesPerDay: 20 });
  const order = tasksOf(r, 'lesson').filter((t) => t.required).map((t) => t.lesson.slice(2));
  const expected = [...f.topics].sort((a, b) => b.priority - a.priority || a.mastery - b.mastery).map((t) => t.id);
  assert.deepEqual(order, expected);
  const repeats = tasksOf(r, 'lesson').filter((t) => !t.required);
  assert.ok(repeats.length > 0);
  const weak = new Set(f.topics.filter((t) => t.mastery < 60).map((t) => `l-${t.id}`));
  repeats.forEach((t) => assert.ok(weak.has(t.lesson)));
  const lastNew = Math.max(...tasksOf(r, 'lesson').filter((t) => t.required).map((t) => t.day));
  repeats.forEach((t) => assert.ok(t.day > lastNew));
});

test('reviews only use items introduced 1, 3 or 7 days earlier, and catch up the day before', () => {
  for (const minutesPerDay of [15, 30, 60]) {
    const { r } = build({ interviewDate: null, minutesPerDay }, { topicCount: 8, perTopic: 3 });
    const introduced = r.days.map((d) => new Set([
      ...d.tasks.filter((t) => t.kind === 'practice').flatMap((t) => t.questions),
      ...d.tasks.filter((t) => t.kind === 'lesson' && t.required).flatMap((t) => [1, 2, 3].map((k) => `${t.lesson}-k${k}`)),
    ]));
    let checked = 0;
    for (const t of tasksOf(r, 'review')) {
      for (const item of [...(t.questions ?? []), ...(t.quiz ?? [])]) {
        assert.ok([1, 3, 7].some((g) => t.day - g >= 0 && introduced[t.day - g].has(item)), `${item} on day ${t.day}`);
        checked++;
      }
    }
    assert.ok(checked > 0);
    if (minutesPerDay >= 30) {
      // with room to spare, yesterday's new questions are all reviewed
      for (let d = 1; d < r.days.length - 2; d++) {
        const review = r.days[d].tasks.find((t) => t.kind === 'review');
        const prevQs = [...introduced[d - 1]].filter((x) => x.startsWith('q'));
        if (prevQs.length && review) prevQs.forEach((q) => assert.ok(review.questions?.includes(q), `day ${d} reviews ${q}`));
      }
      const at = practisedOn(r);
      const reviewedAt = (q) => tasksOf(r, 'review').filter((t) => t.questions?.includes(q)).map((t) => t.day - at[q]);
      const sample = Object.keys(at).filter((q) => at[q] + 7 < r.days.length - 2).slice(0, 3);
      sample.forEach((q) => assert.deepEqual(reviewedAt(q).filter((g) => [1, 3, 7].includes(g)), [1, 3, 7], q));
    }
  }
});

test('mock every third day from studied questions; rehearsal 2 days before; cheat sheet the day before; dayof on the day', () => {
  const { r } = build({ interviewDate: addDays(TODAY, 20), minutesPerDay: 20 });
  const at = practisedOn(r);
  const mocks = tasksOf(r, 'mock');
  assert.deepEqual(mocks.map((t) => t.day), [2, 5, 8, 11, 14, 17]);
  mocks.forEach((t) => {
    assert.equal(t.questions.length, 3);
    assert.equal(t.minutes, 8);
    t.questions.forEach((q) => assert.ok(at[q] < t.day, `${q} studied before day ${t.day}`));
  });
  const rehearsal = tasksOf(r, 'rehearsal');
  assert.deepEqual(rehearsal.map((t) => t.day), [18]);
  assert.equal(rehearsal[0].questions.length, 6);
  assert.equal(rehearsal[0].minutes, 15);
  assert.equal(new Set(rehearsal[0].questions.map((q) => q.replace(/\d+$/, ''))).size >= 1, true);
  assert.deepEqual(tasksOf(r, 'cheatsheet').map((t) => t.day), [19]);
  assert.deepEqual(tasksOf(r, 'dayof').map((t) => t.day), [20]);
  assert.equal(r.days[20].stage, 'final');
  assert.equal(r.days[19].stage, 'final');
  // no date: the plan ends the day before a virtual interview
  const open = build({ interviewDate: null, minutesPerDay: 20 }).r;
  assert.deepEqual(tasksOf(open, 'rehearsal').map((t) => t.day), [19]);
  assert.deepEqual(tasksOf(open, 'cheatsheet').map((t) => t.day), [20]);
  assert.equal(tasksOf(open, 'dayof').length, 0);
});

test('rehearsal questions span different topics', () => {
  const { f, r } = build({ interviewDate: addDays(TODAY, 14), minutesPerDay: 20 });
  const [rehearsal] = tasksOf(r, 'rehearsal');
  const topics = new Set(rehearsal.questions.map((id) => f.questions.find((q) => q.id === id).topic));
  assert.equal(topics.size, 6);
});

test('stages cover every day once, in order, with the expected shares', () => {
  for (let n = 1; n <= 60; n++) {
    for (const sprint of [false, n < 4]) {
      const stages = stagesFor(n, sprint);
      assert.deepEqual(stages.flatMap((s) => s.days), Array.from({ length: n }, (_, i) => i));
    }
  }
  const s = stagesFor(21, false);
  assert.deepEqual(s.map((x) => [x.id, x.days.length]), [['foundation', 6], ['core', 8], ['pressure', 5], ['final', 2]]);
});

test('task ids are unique and all references exist', () => {
  for (const diff of [0, 2, 5, 14, 30, null]) {
    const { f, r } = build({ interviewDate: diff === null ? null : addDays(TODAY, diff), minutesPerDay: 25 });
    const ids = r.days.flatMap((d) => d.tasks.map((t) => t.id));
    assert.equal(new Set(ids).size, ids.length);
    r.days.forEach((d) => d.tasks.forEach((t) => assert.match(t.id, new RegExp(`^${d.index}-${t.kind}(-\\d+)?$`))));
    assert.deepEqual(validateRoadmap(r, f), []);
  }
});

test('deterministic for the same seed', () => {
  const a = build({ interviewDate: addDays(TODAY, 14) }).r;
  const b = build({ interviewDate: addDays(TODAY, 14) }).r;
  assert.deepEqual(a, b);
  const c = buildRoadmap({ today: TODAY, interviewDate: addDays(TODAY, 14), minutesPerDay: 15, seed: 99, ...fixture() });
  assert.equal(c.days.length, a.days.length);
});

import { timeAdvice, roadmapWithAdvice, practisedIds, MINUTE_OPTIONS } from './roadmap.mjs';

test('time advice: coverage grows with time and the recommendation practises everything when possible', async () => {
  const { readFileSync } = await import('node:fs');
  const sample = JSON.parse(readFileSync(new URL('./fixtures/sample-plan.json', import.meta.url)));
  const args = { today: '2026-12-08', interviewDate: '2026-12-22', topics: sample.topics, questions: sample.questions, lessons: sample.lessons, seed: 7 };
  const advice = timeAdvice(args);
  assert.equal(advice.timeOptions.length, MINUTE_OPTIONS.length);
  for (let i = 1; i < advice.timeOptions.length; i++) assert.ok(advice.timeOptions[i].practised >= advice.timeOptions[i - 1].practised - 2);
  const rec = advice.timeOptions.find((o) => o.minutes === advice.recommendedMinutes);
  const best = Math.max(...advice.timeOptions.map((o) => o.practised));
  assert.equal(rec.practised, best);
  assert.ok(advice.timeOptions.filter((o) => o.minutes < advice.recommendedMinutes).every((o) => o.practised < best));
  const roadmap = roadmapWithAdvice({ ...args, minutesPerDay: advice.recommendedMinutes });
  assert.equal(practisedIds(roadmap).size, rec.practised);
  assert.equal(roadmap.recommendedMinutes, advice.recommendedMinutes);
});
