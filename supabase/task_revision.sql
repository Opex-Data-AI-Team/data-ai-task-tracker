alter table public.tasks add column if not exists revision_reason text;

create or replace function public.return_task_for_revision(
  task_id uuid, expected_version integer, reason text
)
returns setof public.tasks
language plpgsql
security invoker
set search_path = ''
as $$
begin
  if not exists (
    select 1 from public.profiles
    where id = (select auth.uid()) and role = 'team_lead'
  ) then
    raise exception 'Only a team lead can return a task for revision.' using errcode = '42501';
  end if;

  if char_length(btrim(coalesce(reason, ''))) not between 1 and 2000 then
    raise exception 'Enter a revision reason between 1 and 2000 characters.';
  end if;

  return query
    update public.tasks as task
    set status = 'In Progress',
        progress = 0,
        cycle_version = greatest(coalesce(task.cycle_version, 1), 1) + 1,
        revision_reason = btrim(reason),
        updated_at = now()
    where task.id = task_id
      and greatest(coalesce(task.cycle_version, 1), 1) = expected_version
      and task.progress = 100
      and lower(coalesce(task.status, '')) not in ('completed', 'complete', 'done')
    returning task.*;

  if not found then
    raise exception 'The task changed or is no longer awaiting review. Refresh and try again.';
  end if;
end;
$$;

revoke execute on function public.return_task_for_revision(uuid, integer, text) from public;
grant execute on function public.return_task_for_revision(uuid, integer, text) to authenticated;
