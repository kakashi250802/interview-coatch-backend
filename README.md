# Interview Coach — backend

Self-hosted Supabase (auth, Postgres, storage) plus a small Node API for the AI features.
The iOS app lives in a separate repository.

```
iOS app ──► https://interviewcoach-supabase.<domain>  (auth, rest, storage)  ──► Supabase gateway :18100
        └─► https://interviewcoach-api.<domain>       (AI, account delete)  ──► Node API :8797 ──► LLM provider
```

| Folder | What |
| --- | --- |
| `supabase/migrations` | Schema, row-level security, storage buckets. Apply in order. |
| `supabase/prepare.py` | Turns a copy of Supabase's `docker/` folder into this isolated instance (ports, domain, providers). |
| `api/` | `POST /v1/ai/{goal_check,jd,follow_up,score,speech}`, `POST /v1/plans` + `GET /v1/plans/:id` (AI preparation plan), `POST /v1/extract-link`, `POST /v1/account/delete`, `GET /health`; `cleanup.mjs` deletes recordings older than 30 days (daily timer). No dependencies, Node 22+, tests: `cd api && node --test`. |
| `api/fixtures` | The bundled sample plan (`sample-plan.json`) and its hand-written parts; rebuild with `node api/scripts/build-sample-plan.mjs`. |
| `docs/plan-content.md` | The plan document contract (PlanContent v1) shared with the iOS app. |

## Rules

- **No secrets in this repository** (it is public). Keys live on the server: Supabase in its `.env`, the API in `/etc/interviewcoach-api.env` (root, 0600). See `api/.env.example` for the names.
- Every user table is owner-only through RLS. `ai_calls` / `ai_quota` are service-role only.
- AI requests need a Supabase user JWT, then reserve quota (`ic_reserve_ai_request`), then call the provider; every call is logged with its cost in `ai_calls`.
- Learner text (answers, job descriptions, CVs) is treated as untrusted data in every prompt.
- Links are fetched only through `/v1/extract-link`, which refuses private and internal addresses (SSRF).

See [DEPLOYMENT.md](DEPLOYMENT.md) for the server setup.
