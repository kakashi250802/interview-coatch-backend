# Deployment

Runs on the shared Oracle ARM VPS next to other projects. Everything here is isolated by name and port;
don't touch the other Supabase instances on the machine.

| Piece | Where |
| --- | --- |
| Supabase (docker compose project `interviewcoach`) | `~/interviewcoach-supabase`, gateway on `127.0.0.1:18100`, Postgres `127.0.0.1:15433` |
| Services started | `db auth rest storage imgproxy api-gw` only (no studio, realtime, functions, pooler) |
| API (systemd `interviewcoach-api`) | `~/interviewcoach-api`, `127.0.0.1:8797`, env `/etc/interviewcoach-api.env` |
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
rsync -a --exclude node_modules api/ <server>:~/interviewcoach-api/
# create /etc/interviewcoach-api.env from api/.env.example (ANON / SERVICE_ROLE keys from the Supabase .env), chmod 600
sudo cp ~/interviewcoach-api/interviewcoach-api.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now interviewcoach-api
curl -s 127.0.0.1:8797/health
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

## Status

- Live: `https://interviewcoach-supabase.<domain>` (auth, rest, storage) and `https://interviewcoach-api.<domain>/health`.
  DNS records and Caddy blocks are in place; the Caddyfile backup is `/etc/caddy/Caddyfile.bak-interviewcoach`.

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
- Not done yet: STT / pronunciation provider, RevenueCat webhook, 30-day recording cleanup job, question seed data.
