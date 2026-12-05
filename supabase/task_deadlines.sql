alter table public.tasks
  add column if not exists deadline_at timestamptz,
  add column if not exists completed_at timestamptz;

create or replace function public.track_task_deadline_and_completion()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if new.deadline_at is distinct from old.deadline_at
    and (select auth.uid()) is not null
    and not exists (
      select 1 from public.profiles
      where id = (select auth.uid()) and role = 'team_lead'
    )
  then
    raise exception 'Only a team lead can change a task deadline.' using errcode = '42501';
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
before update of deadline_at, status, completed_at on public.tasks
for each row execute function public.track_task_deadline_and_completion();
