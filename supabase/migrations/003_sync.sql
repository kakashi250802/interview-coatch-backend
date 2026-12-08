-- Interview Coach: device sync and recorded answers.
-- app_state keeps the app's whole saved state (goal, plan progress, streak, settings) per account,
-- so a new phone or a sign-in after sign-out picks up where the person left off. Last write wins;
-- the app keeps `client_updated_at` (when the change happened on the phone) to decide which side is newer.

create table public.app_state (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  snapshot jsonb not null,
  schema_version int not null default 1,
  client_updated_at timestamptz not null,
  updated_at timestamptz not null default now()
);
create trigger app_state_touch before update on public.app_state for each row execute function public.ic_touch();

alter table public.app_state enable row level security;
create policy "own app state" on public.app_state for all to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
grant select, insert, update, delete on public.app_state to authenticated;

-- Answers recorded in the interview room. The question library is still bundled in the app,
-- so the question text is stored with the answer until question ids exist on the server.
alter table public.attempts add column prompt text check (char_length(prompt) <= 500);
alter table public.attempts alter column user_id set default auth.uid();
create index attempts_audio_created on public.attempts(created_at) where audio_path is not null;
