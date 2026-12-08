-- Interview Coach: AI preparation plans (docs/plan-content.md, PlanContent v1).
-- The API (service role) builds the plan in the background and writes its status, progress step and content.
-- Signed-in users may read their own plans but not write them.

-- Goals: what the person is preparing for, the pasted description and CV, the explanations language.
alter table public.goals
  add column kind text not null default 'job'
    check (kind in ('job','internship','scholarship','admission','competition','visa','other')),
  add column source_text text check (char_length(source_text) <= 20000),
  add column profile_text text check (char_length(profile_text) <= 15000),
  add column language text check (char_length(language) <= 35);
-- Rounds now depend on the kind (e.g. "Judges' Q&A", "Visa officer"): any short text.
alter table public.goals drop constraint if exists goals_round_check;
alter table public.goals add constraint goals_round_check check (char_length(round) <= 80);

-- Plans: build status, progress and the content document.
alter table public.plans
  add column status text not null default 'building' check (status in ('building','ready','failed')),
  add column step int not null default 0 check (step between 0 and 5),   -- finished pipeline steps
  add column error text check (char_length(error) <= 1000),
  add column content jsonb,
  add column kind text check (kind in ('job','internship','scholarship','admission','competition','visa','other')),
  add column updated_at timestamptz not null default now();
create trigger plans_touch before update on public.plans for each row execute function public.ic_touch();
create index plans_user_created on public.plans(user_id, created_at desc);
create index plans_building on public.plans(status) where status = 'building';

-- Owner-only read; writes only through the API's service role.
drop policy if exists "own plans" on public.plans;
create policy "read own plans" on public.plans for select to authenticated using (user_id = auth.uid());
revoke insert, update, delete, truncate, references, trigger on public.plans from anon, authenticated;
revoke all on public.plans from anon;
grant select on public.plans to authenticated;
