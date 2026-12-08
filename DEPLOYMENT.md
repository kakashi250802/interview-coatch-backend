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

- Sign in: Apple (native id_token, client id = the app's bundle id). Email, phone, anonymous and Google are off.
  Google needs OAuth client ids first.
- AI: `LLM_API_KEY` is empty until the project's own CKEY key is added; endpoints answer `503 ai_not_configured`.
- Not done yet: STT / pronunciation provider, RevenueCat webhook, 30-day recording cleanup job, question seed data.
