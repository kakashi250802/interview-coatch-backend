# Plan content (v1)

The document the server builds for one goal and the app renders. Stored in `plans.content` (jsonb) and cached
on the phone. **The interview language follows the target** (`interviewLanguage`, e.g. `ja` for a Japanese job
description): questions, sample answers, phrases, summaries and every other main field are written in it.
Every field named `translation` (and `*Translation`) is in the person's own language (`language`, a BCP-47 code
such as `vi`, `es`, `en`); when the person already speaks the interview language (same base language, e.g. `vi`
and `vi-VN`; `zh-Hans` and `zh-Hant` count as different) translations are empty strings. Everything is written
in plain, easy words (about CEFR B1). A plan without `interviewLanguage` (older plans) is English.

```ts
type PlanContent = {
  version: 1
  kind: Kind                       // what the person is preparing for
  language: string                 // the person's own language (translations, quiz feedback), e.g. "vi"
  interviewLanguage?: string       // language the interview is held in, e.g. "ja"; missing = "en"
  sample?: boolean                 // true for the bundled demo plan (AI not set up)
  createdAt: string                // ISO date-time
  brief: Brief                     // ① analysis of the description (+ CV when given)
  topics: Topic[]                  // ② 8–12 topics
  questions: PlanQuestion[]        // ③ 40–80 questions
  lessons: Lesson[]                // ④ one per topic
  cheatSheet: CheatSheet           // ④ one-page review for the day before
  roadmap: Roadmap                 // ⑤ built by code from the above
}

type Kind = "job" | "internship" | "scholarship" | "admission" | "competition" | "visa" | "other"

type Brief = {
  title: string                    // position / program / competition / visa type
  organization: string | null      // company / school / organizer / embassy; null when unknown
  level: string | null             // e.g. "Mid-level", "Master's", "National final"
  summary: string                  // 2–3 sentences, interview language
  summaryTranslation: string
  mustHave: Item[]                 // required skills / criteria
  niceToHave: Item[]
  responsibilities: Item[]         // or: what the program/judges/officer care about
  culture: Item[]                  // values / tone read from the description
  rounds: { name: string, what: string, whatTranslation: string }[]   // likely interview stages / formats
  keywords: string[]               // words worth using in answers
  strengths: Item[]                // from the CV vs the description (empty without CV)
  gaps: { text: string, advice: string, adviceTranslation: string }[] // what to prepare to cover
}
type Item = { text: string, translation: string }

type Topic = {
  id: string                       // slug, e.g. "stakeholder-management"
  name: string
  nameTranslation: string
  category: "behavioral" | "role" | "industry" | "motivation" | "organization" | "communication" | "closing"
  priority: 1 | 2 | 3              // 3 = most important for this description
  mastery: number                  // 0–100 estimate from the assessment (40 when unknown)
  why: string                      // why it matters here (interview language)
  whyTranslation: string
}

type PlanQuestion = {
  id: string                       // "q1", "q2", …
  topic: string                    // Topic.id
  type: "behavioral" | "situational" | "technical" | "motivation" | "organization" | "closing" | "pitch"
  difficulty: 1 | 2 | 3
  text: string                     // the question as Alex asks it
  translation: string
  lookingFor: Item[]               // 2–3 things a strong answer shows
  framework: { label: string, hint: string, hintTranslation: string }[]  // e.g. STAR steps, or Pitch/Problem/…
  sample: string                   // strong sample answer, 60–120 words, uses CV facts when available
  followUps: string[]              // 1–3 likely follow-up questions
}

type Lesson = {
  id: string                       // "l-<topic id>"
  topic: string
  title: string
  titleTranslation: string
  points: Item[]                   // 3–4 key ideas
  phrases: { en: string, translation: string }[]   // 4–6 useful phrases; `en` holds the phrase in the interview language
  mistakes: Item[]                 // 2–3 common mistakes
  example: { question: string, answer: string }    // short worked example (interview language)
  quiz: QuizItem[]                 // 2–3 quick checks for daily review
}
type QuizItem = {
  id: string                       // "<lesson id>-k1"
  prompt: string                   // interview language
  options: string[]                // 3–4 options
  answer: number                   // index into options
  right: string                    // why it's right (person's language)
  wrong: string                    // hint when wrong (person's language)
}

type CheatSheet = {
  opening: string                  // a 30–45 s self-introduction tailored to the description (interview language)
  stories: { title: string, useFor: string[] }[]   // 3–5 stories to prepare and which questions they cover
  keyPoints: Item[]                // what to make sure the interviewer hears
  questionsToAsk: string[]         // 3–5 good questions to ask them (interview language)
  dayOf: Item[]                    // checklist for the day itself
}

type Roadmap = {
  start: string                    // YYYY-MM-DD, day 0
  interviewDate: string | null
  minutesPerDay: number
  stages: { id: string, title: string, subtitle: string, days: number[] }[]
  days: Day[]
  // Daily-time advice (code, no AI): how many questions each daily time practises, and the smallest time
  // that practises them all. Present on plans built after 2026-12-08.
  recommendedMinutes?: number
  totalQuestions?: number
  timeOptions?: { minutes: number, practised: number }[]   // minutes ∈ 10, 15, 20, 30, 45, 60
}
type Day = {
  index: number                    // 0-based
  date: string                     // YYYY-MM-DD
  stage: string                    // Stage.id
  title: string                    // e.g. "Tell your leadership story"
  focus: string[]                  // Topic.id
  minutes: number                  // planned total, ≤ minutesPerDay (+2 tolerance)
  tasks: Task[]
}
type Task = {
  id: string                       // "<day>-<kind>[-n]", unique in the plan
  kind: "lesson" | "practice" | "review" | "mock" | "rehearsal" | "cheatsheet" | "dayof"
  title: string
  minutes: number
  required: boolean
  lesson?: string                  // Lesson.id (kind lesson)
  questions?: string[]             // PlanQuestion.id (practice, review, mock, rehearsal)
  quiz?: string[]                  // QuizItem.id (review)
}
```

## Roadmap rules (code, not AI)

- Days: from today to the interview date (cap 60); no date → 21 days. Under 3 days → sprint (few tasks, most
  important topics only, a rehearsal every day).
- Stages: Foundation (~30 %), Core practice (~40 %), Pressure & polish (~20 %), Final (last 1–2 days).
- Each day: one lesson (topics by priority, then lowest mastery; weak topics come back once all are covered),
  practice with new questions of that day's focus, a review of questions/quiz items introduced 1, 3 and 7 days
  earlier, a mock interview (3 questions from what has been studied) every third day, a full rehearsal (6
  questions across topics) two days before the interview, the cheat sheet the day before, and a `dayof`
  checklist on the interview day.
- Minutes: lesson 4, practice 2.5 per question, review 0.5 per item (max 5), mock 8, rehearsal 15,
  cheatsheet 5, dayof 3. Trim optional tasks first so a day fits `minutesPerDay`.
- Every question appears in practice at least once when the days allow; every `mustHave` topic is practised.

## Daily time

- At setup the person picks a daily time or "Let Alex decide" (`goal.autoMinutes: true`): the plan then uses
  `recommendedMinutes`.
- `POST /v1/plans/:id/reschedule {minutesPerDay}` rebuilds only the roadmap for a new daily time (same start
  day and interview date, no AI calls) and returns the plan like `GET /v1/plans/:id`.
