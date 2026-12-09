# Deployment

Runs on the shared Oracle ARM VPS next to other projects. Everything here is isolated by name and port;
don't touch the other Supabase instances on the machine.

| Piece | Where |
| --- | --- |
| Supabase (docker compose project `interviewcoach`) | `~/interviewcoach-supabase`, gateway on `127.0.0.1:18100`, Postgres `127.0.0.1:15433` |
| Services started | `db auth rest storage imgproxy api-gw` only (no studio, realtime, functions, pooler) |
| API (systemd `interviewcoach-api`) | `~/interviewcoach-api`, `127.0.0.1:8797`, env `/etc/interviewcoach-api.env` |
| Recording cleanup (systemd `interviewcoach-cleanup.timer`) | `~/interviewcoach-api/cleanup.mjs`, daily 03:30 UTC, same env file |
| HTTPS | Caddy: `interviewcoach-supabase.<domain>` → `/auth/v1/*`, `/rest/v1/*`, `/storage/v1/*` on :18100; `interviewcoach-api.<domain>` → :8797 |
| DNS | Cloudflare, A records to the VPS, **DNS only** (grey cloud) so Caddy can issue certificates |

## First install

```sh
# on the server, from a copy of Supabase's docker/ folder (setup.sh or the repo)
cp .env.example .env && chmod 600 .env
sh utils/generate-keys.sh --update-env
python3 prepare.py
sudo docker compose up -d db auth rest storage imgproxy api-gw
for f in migrations/*.sql; do sudo docker exec -i interviewcoach-supabase-db psql -v ON_ERROR_STOP=1 -U postgres -d postgres < $f; done
sudo docker exec interviewcoach-supabase-db psql -U postgres -c "notify pgrst, 'reload schema'"
```

API:

```sh
rsync -a --exclude node_modules --exclude '*.test.mjs' --exclude '.env*' api/ <server>:~/interviewcoach-api/
# create /etc/interviewcoach-api.env from api/.env.example (ANON / SERVICE_ROLE keys from the Supabase .env), chmod 600
sudo cp ~/interviewcoach-api/interviewcoach-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now interviewcoach-api
curl -s 127.0.0.1:8797/health
```

Alex's voice needs `ffmpeg` on the server (`sudo apt-get install -y ffmpeg`) to cut batched recordings.
The API creates the private `speech` bucket itself on first use.

### Alex's voice (text-to-speech)

- Every line is stored once in the `speech` bucket (`speech/<voice>/<hash>.mp3`). `POST /v1/ai/speech` returns a
  stored line at once (header `x-speech-cache: hit`, no quota used); a new line is made with `TTS_MODEL`
  (one retry) and stored.
- When a plan is ready, its questions and first follow-ups are read ahead with `TTS_BATCH_MODEL`: up to 8 lines
  per request joined by an ElevenLabs `[long pause]` tag, cut at the longest silences, checked against the text
  lengths, else one request per line. CKEY charges per request, so a plan of ~96 lines costs ~12 requests instead of 96.
- Live voice: `wowztools/ElevenLabs-TTS` (fast, less steady). Batch: `Speakvela/ElevenLabs-TTS` (slow, steady).
  Speakvela ignores ElevenLabs voice names; use a voice ID. Jessica: `cgSgspJ2msm6clMCkdW9` (works on both).
- Changing `TTS_VOICE` starts a new folder in the bucket; bump `voiceVersion` in the app's `AlexVoice.swift` too.

### Drills (deep multiple-choice banks)

- When a plan is ready, `drills.mjs` builds 60–100 questions per lesson topic in the background (one syllabus call,
  ~5 question calls, top-ups) and stores them in the private `drills` bucket (`drills/<plan>/<topic>.json` + `index.json`).
  About 6 LLM calls and ~100 VND per topic; not taken from the person's daily AI quota (bounded by plans per day).
- Self-introduction, motivation and closing topics get no drills unless the interview language differs from the
  learner's (then language drills). Plans built with `focus: "expertise"` skip those topics altogether.
- The app reads `GET /v1/plans/:id/drills` and `/drills/:topic`.

### Claude API for development

`LLM_PROVIDER=anthropic` sends every text-model call (plans, drills, description reading, scoring, follow-ups)
to the Claude API with `ANTHROPIC_API_KEY` (`llm.mjs`, official `@anthropic-ai/sdk`; run `npm install --omit=dev`
in `~/interviewcoach-api` after deploying). Short calls (scoring, follow-ups, description reading) use `ANTHROPIC_MODEL_FAST` (default `claude-haiku-5-5`,
the low-cost model, effort `low`); plan and drill steps use `ANTHROPIC_MODEL` (default `claude-opus-5-5`, effort
`medium`, server-side refusal fallback on). `ANTHROPIC_BATCH=1` builds drill banks through the Message Batches API
(half price; rounds of syllabi, questions and top-ups, each one batch), then the 10–15 minute topic readings in one more batch. Deep-dive questions on a learner's weak points (`POST /v1/plans/:id/deepdive`, built while they wait) use `ANTHROPIC_MODEL_DEEP` (default `claude-sonnet-5-5`, about $0.11 for 30 questions). Text-to-speech stays on CKEY. `GET /health`
shows the active provider. Set `LLM_PROVIDER=ckey` (or remove it) to go back.

Schema changes later: copy the new file to `~/interviewcoach-supabase/migrations/`, apply it the same way
(`psql -v ON_ERROR_STOP=1 < file`), then `notify pgrst, 'reload schema'`. Applied: `001`–`004`.

## AI preparation plan

`POST /v1/plans` builds the person's plan (`docs/plan-content.md`, PlanContent v1) in the background inside the
API process; the app polls `GET /v1/plans/:id`.

| Endpoint | Request | Response |
| --- | --- | --- |
| `POST /v1/plans` | `{kind, goal: {title, organization?, date?: "YYYY-MM-DD", round?, minutesPerDay?: 5–60, level?}, sourceText?: ≤ 20000 chars, profileText?: ≤ 15000, assessment?: {scores, notes} ≤ 4000 chars JSON, language?: BCP-47 (the person's own), interviewLanguage?: BCP-47 (the language of the interview; default: guessed from sourceText), today?: "YYYY-MM-DD"}` | `202 {id}`; `503 ai_not_configured` (nothing stored, the app shows its bundled sample), `401`, `400 bad_*`, `413 too_large`, `429 plan_limit_reached` (3 builds a day) / `limit_reached` (AI quota) |
| `GET /v1/plans/:id` | owner only | `{id, status: building\|ready\|failed, step: 0–5, error, content}`; `content` only when ready |
| `POST /v1/extract-link` | `{url}` | `{text ≤ 20000 chars, title}`; `400 bad_url / blocked_address`, `415 unsupported_type`, `422 no_text`, `502 fetch_failed / too_many_redirects`, `504 timeout`, `429` over 30 links an hour |

Pipeline (`api/plan.mjs`, prompts in `api/plan-prompts.mjs`, validators in `api/plan-schema.mjs`):
① brief → ② topics (8–12) → ③ questions, 5 per topic, in parallel calls of 2 topics, while ④ lessons run in
parallel calls of up to 4 topics → ④ cheat sheet → ⑤ roadmap (`api/roadmap.mjs`, code, deterministic, seeded by the plan id).
`plans.step` is the number of finished steps. Each reply is checked against the contract; a bad reply is sent
back once with the problems listed ("repair"), then the plan fails with a readable `error`. Questions with an
unknown topic and near-duplicates are dropped. A restart marks plans still `building` as failed; a plan
building for over 15 minutes is reported failed too.

Limits: 3 plan builds per user per UTC day (`MAX_PLANS_PER_USER_DAY`), and every LLM call (including repairs)
reserves one request of the normal AI quota (`ic_reserve_ai_request`), so a plan uses about 12 of the 60 a day.
Calls use `PLAN_MAX_TOKENS` (8000) and `PLAN_TIMEOUT_MS` (90 s). Every call is logged in `ai_calls` as
`plan_brief`, `plan_topics`, `plan_questions`, `plan_lessons` or `plan_cheatsheet` with tokens and cost.

Measured on `deepseek-v4.1-flash` (job, Vietnamese, with CV, 12 topics / 60 questions): 12 calls, ~17k input +
~47k output tokens, ~$0.06, 66 s. A 25-question call needed over 8000 output tokens and was cut off, which is why
questions go 2 topics per call.

`goals` keeps `kind`, `source_text`, `profile_text` and `language`; the API deactivates the previous active goal
and inserts the new one. `plans` is readable by its owner and written only by the service role (`004_plans.sql`).

`/v1/extract-link` reads a public page server-side: http(s) on ports 80/443/8080/8443 only, no credentials in the
URL; every address the name resolves to must be public (private, loopback, link-local/metadata, CGNAT,
multicast, reserved, IPv6 ULA/link-local and IPv4-mapped forms are refused), checked in the socket's own DNS
lookup; at most 3 redirects, each checked again; 10 s, 2 MB, `text/html` or `text/plain`.

The bundled sample plan (used by the app without AI) is built from hand-written parts:
`node api/scripts/build-sample-plan.mjs` reads `api/fixtures/sample-plan-parts.json`, adds the roadmap, validates,
and writes `api/fixtures/sample-plan.json` and the iOS copy `ios/InterviewCoach/Resources/SamplePlan/sample-plan.json`.
`node --test` fails if the fixture is out of date.

Recording cleanup (privacy policy: answer recordings are kept 30 days). `api/cleanup.mjs` walks the private
`recordings` bucket through the Storage list API, clears `attempts.audio_path` for objects created more than
`RECORDING_DAYS` (default 30) days ago, then deletes them with the Storage API so the files go too. It logs
counts only and exits non-zero on any failed request; a run that stops halfway is finished by the next one.

```sh
sudo cp ~/interviewcoach-api/interviewcoach-cleanup.{service,timer} /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now interviewcoach-cleanup.timer
systemctl list-timers interviewcoach-cleanup.timer
# run now / see the log
sudo systemctl start interviewcoach-cleanup.service && journalctl -u interviewcoach-cleanup -n 20 -o cat
# dry run with the service's environment (lists, changes nothing)
sudo systemd-run --quiet --wait --pipe --collect -p User=ubuntu -p EnvironmentFile=/etc/interviewcoach-api.env \
  /usr/bin/node /home/ubuntu/interviewcoach-api/cleanup.mjs --dry-run
```

Caddy (`/etc/caddy/Caddyfile`), then `caddy validate` and `systemctl reload caddy`:

```
interviewcoach-supabase.<domain> {
    encode gzip
    @api path /auth/v1/* /rest/v1/* /storage/v1/*
    handle @api {
        reverse_proxy 127.0.0.1:18100
    }
    handle {
        respond "Not found" 404
    }
}

interviewcoach-api.<domain> {
    encode gzip
    reverse_proxy 127.0.0.1:8797
}
```

## Public website

`site/` is the public website at `https://interviewcoach.<domain>`: home (`/`), `/privacy`, `/terms`,
`/support`. These URLs go in App Store Connect (privacy policy, support URL) and in the Google OAuth
consent screen (Branding: home page, privacy policy, terms). Plain static HTML + `styles.css`: no
JavaScript, no external fonts or trackers. Each page is `<name>/index.html`; Caddy's `try_files` serves
it at `/<name>` without a trailing slash. Unknown paths get `404.html` with status 404.

Redeploy after editing (from `backend/`):

```sh
rsync -a --delete --exclude .DS_Store site/ <server>:~/interviewcoach-site/
ssh <server> 'sudo rsync -a --delete ~/interviewcoach-site/ /var/www/interviewcoach/ \
  && sudo chown -R root:root /var/www/interviewcoach \
  && sudo find /var/www/interviewcoach -type d -exec chmod 755 {} + \
  && sudo find /var/www/interviewcoach -type f -exec chmod 644 {} +'
for p in / /privacy /terms /support; do curl -s -o /dev/null -w "%{http_code} $p\n" https://interviewcoach.<domain>$p; done
```

No Caddy reload is needed for content changes. Pages are cached for 5 minutes (`Cache-Control`).
When the policy or terms change, update the "Effective date" line on that page.

Caddy block (appended once; backup `/etc/caddy/Caddyfile.bak-ic-site`):

```
interviewcoach.<domain> {
	root * /var/www/interviewcoach
	encode gzip
	header {
		Strict-Transport-Security "max-age=31536000"
		X-Content-Type-Options "nosniff"
		X-Frame-Options "DENY"
		Referrer-Policy "strict-origin-when-cross-origin"
		Permissions-Policy "camera=(), microphone=(), geolocation=()"
		Content-Security-Policy "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
		Cache-Control "public, max-age=300"
		-Server
	}
	try_files {path}/index.html {path}
	file_server
	handle_errors 404 {
		rewrite * /404.html
		file_server
	}
}
```

The CSP allows only same-origin CSS and images: adding a script, web font or external image needs a
CSP change too.

## Status

- Live: `https://interviewcoach-supabase.<domain>` (auth, rest, storage) and `https://interviewcoach-api.<domain>/health`.
  DNS records and Caddy blocks are in place; the Caddyfile backup is `/etc/caddy/Caddyfile.bak-interviewcoach`.
- Live: public website `https://interviewcoach.<domain>` (`/`, `/privacy`, `/terms`, `/support`), effective date 8 December 2026.

- Sign in (no guest mode): Apple and Google (native ID tokens), and email with a 6-digit code.
  Phone and anonymous are off.
  - One email = one account: identities with the same verified email join automatically.
    `GOTRUE_SECURITY_MANUAL_LINKING_ENABLED: "true"` (compose) lets a signed-in person connect Apple /
    Google in Settings → Personal info (`link_identity` on the ID-token grant), for Apple "Hide My Email"
    or a Google account with another address.
  - Apple: client id = the app's bundle id.
  - Google: Google Cloud project "Interview Coach", iOS OAuth client; the consent screen is in **Testing**
    (only listed test users) until Branding has a privacy policy and home page and the app is published.
  - Email: SMTP through the Brevo account Shiftlino uses (`SMTP_*` in `.env`, never in git), sender
    "Interview Coach". Added to the auth service in `docker-compose.yml`:
    ```yaml
    GOTRUE_MAILER_OTP_EXP: "600"
    GOTRUE_MAILER_OTP_LENGTH: "6"
    GOTRUE_MAILER_SUBJECTS_MAGIC_LINK: "{{ .Token }} is your Interview Coach code"
    GOTRUE_MAILER_SUBJECTS_CONFIRMATION: "{{ .Token }} is your Interview Coach code"
    GOTRUE_MAILER_TEMPLATES_MAGIC_LINK: https://interviewcoach-api.<domain>/email/code.html
    GOTRUE_MAILER_TEMPLATES_CONFIRMATION: https://interviewcoach-api.<domain>/email/code.html
    ```
    The template (`api/email/code.html`) is served by the API. The code leads the subject and preview so
    it shows in mail notifications; Apple Mail also offers it above the keyboard.
- AI: `LLM_API_KEY` is set (`/health` → `ai: true`). Without it, the AI endpoints and `POST /v1/plans` answer `503 ai_not_configured`.
- Plans: live (migration `004_plans.sql` applied 8 December 2026); one real build verified end to end.
- Recordings: deleted after 30 days by `interviewcoach-cleanup.timer` (daily 03:30 UTC, up to 10 min random delay,
  catches up after downtime).
- Not done yet: STT / pronunciation provider, RevenueCat webhook, question seed data.
