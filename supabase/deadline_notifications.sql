-- Store the project's service-role key in Supabase Vault before task changes
-- are written after this migration:
-- select vault.create_secret('<service-role-key>', 'supabase_service_role_key');

create schema if not exists net;
create extension if not exists pg_net with schema net;
create extension if not exists pg_cron with schema pg_catalog;

alter table public.tasks
  add column if not exists deadline_at timestamptz,
  add column if not exists due_at timestamptz,
  add column if not exists deadline_notified_at timestamptz;

update public.tasks
set due_at = deadline_at
where due_at is null
  and deadline_at is not null;

create index if not exists tasks_due_notifications_idx
  on public.tasks (due_at)
  where deadline_notified_at is null and due_at is not null;

create or replace function public.track_task_deadline_and_completion()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.due_at is null then
      new.due_at := new.deadline_at;
    elsif new.deadline_at is null then
      new.deadline_at := new.due_at;
    elsif new.due_at is distinct from new.deadline_at then
      raise exception 'The task due_at and deadline_at values must match.';
    end if;
    return new;
  end if;

  if new.due_at is distinct from old.due_at
    and new.deadline_at is distinct from old.deadline_at
    and new.due_at is distinct from new.deadline_at
  then
    raise exception 'The task due_at and deadline_at values must match.';
  elsif new.due_at is distinct from old.due_at then
    new.deadline_at := new.due_at;
  elsif new.deadline_at is distinct from old.deadline_at then
    new.due_at := new.deadline_at;
  end if;

  if (new.deadline_at is distinct from old.deadline_at or new.due_at is distinct from old.due_at)
    and (select auth.uid()) is not null
    and not exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and role = 'team_lead'
    )
  then
    raise exception 'Only a team lead can change a task deadline.' using errcode = '42501';
  end if;

  if new.due_at is distinct from old.due_at then
    new.deadline_notified_at := null;
  end if;

  new.completed_at := old.completed_at;
  if lower(coalesce(new.status, '')) in ('completed', 'complete', 'done')
    and lower(coalesce(old.status, '')) not in ('completed', 'complete', 'done')
  then
    new.completed_at := now();
  end if;
  return new;
end;
$$;

drop trigger if exists track_task_deadline_and_completion on public.tasks;
create trigger track_task_deadline_and_completion
before insert or update on public.tasks
for each row execute function public.track_task_deadline_and_completion();

create or replace function public.call_progress_tracker_edge_function(
  function_name text,
  payload jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  service_role_key text;
begin
  if function_name not in ('notify-task-event', 'send-deadline-reminders') then
    raise exception 'Unsupported Progress Tracker Edge Function: %', function_name;
  end if;

  select decrypted_secret
  into service_role_key
  from vault.decrypted_secrets
  where name = 'supabase_service_role_key'
  limit 1;

  if service_role_key is null or service_role_key = '' then
    raise exception 'Add the supabase_service_role_key secret to Supabase Vault before invoking Edge Functions.';
  end if;

  perform net.http_post(
    url := 'https://ckpzzmodusljhhohjpck.supabase.co/functions/v1/' || function_name,
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'Authorization', 'Bearer ' || service_role_key
    ),
    body := coalesce(payload, '{}'::jsonb),
    timeout_milliseconds := 10000
  );
end;
$$;

revoke all on function public.call_progress_tracker_edge_function(text, jsonb)
  from public, anon, authenticated;

create or replace function public.dispatch_task_notification()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  event_type text;
begin
  if tg_op = 'INSERT' then
    if new.handler_id is null then
      return new;
    end if;
    event_type := 'INSERT';
  else
    if new.handler_id is not distinct from old.handler_id
      and not (
        lower(coalesce(new.status, '')) = 'completed'
        and lower(coalesce(old.status, '')) <> 'completed'
      )
    then
      return new;
    end if;
    event_type := 'UPDATE';
  end if;

  perform public.call_progress_tracker_edge_function(
    'notify-task-event',
    jsonb_build_object(
      'type', event_type,
      'table', 'tasks',
      'schema', 'public',
      'record', to_jsonb(new),
      'old_record', case when tg_op = 'UPDATE' then to_jsonb(old) else null end
    )
  );
  return new;
end;
$$;

drop trigger if exists notify_task_event on public.tasks;
create trigger notify_task_event
after insert or update of handler_id, status on public.tasks
for each row execute function public.dispatch_task_notification();

do $$
declare
  existing_job record;
begin
  for existing_job in
    select jobid from cron.job where jobname = 'send-deadline-reminders'
  loop
    perform cron.unschedule(existing_job.jobid);
  end loop;
end;
$$;

select cron.schedule(
  'send-deadline-reminders',
  '*/15 * * * *',
  $$select public.call_progress_tracker_edge_function('send-deadline-reminders', '{}'::jsonb);$$
);
