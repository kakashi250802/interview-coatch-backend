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
- AI: `LLM_API_KEY` is empty until the project's own CKEY key is added; endpoints answer `503 ai_not_configured`.
- Recordings: deleted after 30 days by `interviewcoach-cleanup.timer` (daily 03:30 UTC, up to 10 min random delay,
  catches up after downtime).
- Not done yet: STT / pronunciation provider, RevenueCat webhook, question seed data.
