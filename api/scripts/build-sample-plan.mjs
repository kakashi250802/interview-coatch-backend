// Builds the bundled sample plan: hand-written steps ①–④ from fixtures/sample-plan-parts.json + the roadmap
// from roadmap.mjs, validated, written to fixtures/sample-plan.json and to the iOS app's bundle.
// Usage (from backend/): node api/scripts/build-sample-plan.mjs [--check]
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assemblePlan } from '../plan.mjs';
import { checkBrief, checkTopics, checkQuestions, checkLessons, checkCheatSheet, validatePlanContent } from '../plan-schema.mjs';

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const IOS = here('../../../ios/InterviewCoach/Resources/SamplePlan/sample-plan.json');

export function buildSample() {
  const parts = JSON.parse(readFileSync(here('../fixtures/sample-plan-parts.json'), 'utf8'));
  const { meta } = parts;
  const lang = meta.language;
  const problems = [];
  const take = (label, { value, errors }) => { errors.forEach((e) => problems.push(`${label}: ${e}`)); return value; };
  const brief = take('brief', checkBrief(parts.brief, lang));
  const topics = take('topics', checkTopics(parts.topics, lang, { hasAssessment: true }));
  const ids = topics.map((t) => t.id);
  const questions = take('questions', checkQuestions(parts.questions, lang, ids, { min: 40 }));
  if (questions.length !== parts.questions.length) problems.push(`questions: ${parts.questions.length - questions.length} dropped`);
  const lessons = take('lessons', checkLessons(parts.lessons, lang, ids));
  const cheatSheet = take('cheatSheet', checkCheatSheet(parts.cheatSheet, lang, questions.map((q) => q.id)));
  const input = {
    kind: meta.kind, language: lang, today: meta.start,
    goal: { title: brief.title, organization: brief.organization, date: meta.interviewDate, minutesPerDay: meta.minutesPerDay, level: brief.level },
  };
  const content = assemblePlan({ input, brief, topics, questions, lessons, cheatSheet, createdAt: meta.createdAt, seed: meta.seed, sample: meta.sample });
  problems.push(...validatePlanContent(content));
  return { content, problems };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const { content, problems } = buildSample();
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  const text = `${JSON.stringify(content, null, 2)}\n`;
  if (process.argv.includes('--check')) { console.log('sample plan is valid'); process.exit(0); }
  writeFileSync(here('../fixtures/sample-plan.json'), text);
  if (existsSync(here('../../../ios/InterviewCoach'))) {
    mkdirSync(dirname(IOS), { recursive: true });
    writeFileSync(IOS, text);
  }
  const practised = new Set(content.roadmap.days.flatMap((d) => d.tasks.filter((t) => t.kind === 'practice').flatMap((t) => t.questions)));
  console.log(`sample plan: ${content.topics.length} topics, ${content.questions.length} questions (${practised.size} practised), ${content.lessons.length} lessons, ${content.roadmap.days.length} days`);
}
