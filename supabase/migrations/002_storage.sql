-- Private bucket for answer recordings: recordings/<user id>/<file>. Max 10 MB, audio only.
-- Recordings older than 30 days are removed by the API's cleanup job (privacy policy).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 10485760, array['audio/m4a','audio/mp4','audio/x-m4a','audio/aac','audio/wav'])
on conflict (id) do nothing;

-- Pre-rendered question audio, readable by signed-in users.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('question-audio', 'question-audio', false, 5242880, array['audio/mpeg','audio/mp4','audio/m4a'])
on conflict (id) do nothing;

create policy "own recordings read" on storage.objects for select to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own recordings write" on storage.objects for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own recordings delete" on storage.objects for delete to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "question audio read" on storage.objects for select to authenticated
  using (bucket_id = 'question-audio');
