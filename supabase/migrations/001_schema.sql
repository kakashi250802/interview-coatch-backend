-- Interview Coach: core schema (docs/01-dac-ta-mvp.md).
-- Every user table is owner-only through RLS. The question library is read-only for signed-in users.
-- AI calls go through the API service (service role), which reserves quota and logs cost here.

create extension if not exists pgcrypto;

-- Profiles ---------------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  name text check (char_length(name) <= 80),
  english_level text check (english_level in ('beginner','intermediate','advanced')),
  reminder_time time,
  bilingual_captions boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Interview goal (one active per user) ------------------------------------------------------
create table public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null check (char_length(role) between 1 and 120),
  company text check (char_length(company) <= 120),
  interview_date date,
  round text check (round in ('Recruiter / HR','Hiring manager','Behavioral','I’m not sure')),
  minutes_per_day int not null default 15 check (minutes_per_day between 5 and 60),
  jd_summary jsonb,                    -- skills / requirements extracted from the job description
  feasibility jsonb,                   -- goal check result (level, reasons, suggestions)
  active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index goals_one_active on public.goals(user_id) where active;

-- Question library -------------------------------------------------------------------------
create table public.questions (
  id text primary key,                 -- stable slug, e.g. 'tell-me-about-yourself'
  prompt text not null,
  topic text not null,                 -- intro, motivation, conflict, failure, leadership…
  skills text[] not null default '{}',
  difficulty int not null default 2 check (difficulty between 1 and 3),
  rounds text[] not null default '{}',
  follow_up_hints text[] not null default '{}',
  sample_answer text,
  audio_path text,                     -- storage path of the pre-rendered question audio
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Plan -------------------------------------------------------------------------------------
create table public.plans (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  goal_id uuid not null references public.goals(id) on delete cascade,
  start_date date not null,
  total_days int not null check (total_days between 1 and 60),
  sprint boolean not null default false,
  version int not null default 1,      -- bumped when the plan is rebuilt (missed days, goal edits)
  created_at timestamptz not null default now()
);

create table public.plan_days (
  id uuid primary key default gen_random_uuid(),
  plan_id uuid not null references public.plans(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  day_index int not null check (day_index >= 0),
  title text not null,
  stage text,
  lesson_id text,
  question_ids text[] not null default '{}',
  completed_at timestamptz,
  completed_steps text[] not null default '{}',
  unique (plan_id, day_index)
);

-- Answers ----------------------------------------------------------------------------------
create table public.attempts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  plan_day_id uuid references public.plan_days(id) on delete set null,
  question_id text references public.questions(id),
  kind text not null default 'practice' check (kind in ('assessment','practice','rehearsal','retry')),
  audio_path text,                     -- recordings/<user id>/<attempt id>.m4a (kept 30 days)
  transcript text,
  words jsonb,                         -- [{w, start, end}] from STT
  duration_sec numeric(6,1),
  follow_ups jsonb,                    -- [{question, transcript}]
  scores jsonb,                        -- {star, content, fluency, pronunciation}
  feedback jsonb,                      -- {good:[], fix:[], rewrite}
  saved boolean not null default false,-- in the answer bank
  created_at timestamptz not null default now()
);
create index attempts_user_created on public.attempts(user_id, created_at desc);

-- Subscriptions (written by the server from RevenueCat / StoreKit) ---------------------------
create table public.subscriptions (
  user_id uuid primary key references auth.users(id) on delete cascade,
  product_id text,
  status text not null default 'trial' check (status in ('trial','active','expired','refunded')),
  free_sessions_used int not null default 0,
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- AI usage: quota and cost per call (server only) -------------------------------------------
create table public.ai_calls (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users(id) on delete set null,
  kind text not null,                  -- goal_check, plan, follow_up, score, jd
  model text,
  input_tokens int,
  output_tokens int,
  cost_usd numeric(10,6),
  ok boolean not null default true,
  created_at timestamptz not null default now()
);
create index ai_calls_user_day on public.ai_calls(user_id, created_at);

create table public.ai_quota (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default (now() at time zone 'utc')::date,
  requests int not null default 0,
  primary key (user_id, day)
);

-- Reserve one AI request for today; false once the per-user or global daily cap is reached.
create function public.ic_reserve_ai_request(p_user uuid, p_user_cap int default 60, p_global_cap int default 5000)
returns boolean language plpgsql security definer set search_path = public as $$
declare used int; total int;
begin
  select coalesce(sum(requests), 0) into total from ai_quota where day = (now() at time zone 'utc')::date;
  if total >= p_global_cap then return false; end if;
  insert into ai_quota(user_id) values (p_user)
    on conflict (user_id, day) do update set requests = ai_quota.requests + 1
    returning requests into used;
  if used > p_user_cap then
    update ai_quota set requests = requests - 1 where user_id = p_user and day = (now() at time zone 'utc')::date;
    return false;
  end if;
  return true;
end $$;
revoke all on function public.ic_reserve_ai_request(uuid, int, int) from public, anon, authenticated;
grant execute on function public.ic_reserve_ai_request(uuid, int, int) to service_role;

-- updated_at ---------------------------------------------------------------------------------
create function public.ic_touch() returns trigger language plpgsql as $$
begin new.updated_at = now(); return new; end $$;
create trigger profiles_touch before update on public.profiles for each row execute function public.ic_touch();
create trigger goals_touch before update on public.goals for each row execute function public.ic_touch();

-- New user → profile + trial row ---------------------------------------------------------------
create function public.ic_new_user() returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, name) values (new.id, nullif(new.raw_user_meta_data->>'full_name', ''))
    on conflict do nothing;
  insert into subscriptions(user_id) values (new.id) on conflict do nothing;
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function public.ic_new_user();

-- RLS ----------------------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.goals enable row level security;
alter table public.questions enable row level security;
alter table public.plans enable row level security;
alter table public.plan_days enable row level security;
alter table public.attempts enable row level security;
alter table public.subscriptions enable row level security;
alter table public.ai_calls enable row level security;
alter table public.ai_quota enable row level security;

create policy "own profile" on public.profiles for all to authenticated
  using (id = auth.uid()) with check (id = auth.uid());
create policy "own goals" on public.goals for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own plans" on public.plans for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own plan days" on public.plan_days for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "own attempts" on public.attempts for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "read questions" on public.questions for select to authenticated using (active);
create policy "read own subscription" on public.subscriptions for select to authenticated
  using (user_id = auth.uid());
-- ai_calls / ai_quota: no policies → only the service role can read or write.

grant select, insert, update, delete on public.profiles, public.goals, public.plans, public.plan_days, public.attempts to authenticated;
grant select on public.questions, public.subscriptions to authenticated;
revoke all on public.ai_calls, public.ai_quota from anon, authenticated;
