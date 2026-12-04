alter table public.tasks
add column if not exists brief_html text,
add column if not exists brief_pdf_path text,
add column if not exists brief_google_doc_url text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('task-briefs', 'task-briefs', false, 10485760, array['application/pdf']::text[])
on conflict (id) do update
set public = false,
    file_size_limit = excluded.file_size_limit,
    allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Team leads upload task brief PDFs" on storage.objects;
create policy "Team leads upload task brief PDFs"
on storage.objects
for insert
to authenticated
with check (
  bucket_id = 'task-briefs'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'team_lead'
  )
);

drop policy if exists "Task participants read task brief PDFs" on storage.objects;
create policy "Task participants read task brief PDFs"
on storage.objects
for select
to authenticated
using (
  bucket_id = 'task-briefs'
  and exists (
    select 1
    from public.tasks as task
    where task.brief_pdf_path = storage.objects.name
      and (
        task.handler_id = (select auth.uid())
        or exists (
          select 1
          from public.task_collaborators as collaborator
          where collaborator.task_id = task.id
            and collaborator.member_id = (select auth.uid())
        )
        or exists (
          select 1
          from public.profiles
          where id = (select auth.uid())
            and role = 'team_lead'
        )
      )
  )
);

drop policy if exists "Team leads delete task brief uploads" on storage.objects;
create policy "Team leads delete task brief uploads"
on storage.objects
for delete
to authenticated
using (
  bucket_id = 'task-briefs'
  and (storage.foldername(name))[1] = (select auth.uid())::text
  and exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'team_lead'
  )
);

notify pgrst, 'reload schema';
