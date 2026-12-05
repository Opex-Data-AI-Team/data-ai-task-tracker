-- Keep earned points even if an administrator later deletes the task.
create table if not exists public.task_completion_points (
  task_id uuid not null,
  member_id uuid not null,
  points integer not null default 10 check (points = 10),
  awarded_at timestamptz not null default now(),
  primary key (task_id, member_id)
);

create index if not exists task_completion_points_member_idx
  on public.task_completion_points (member_id);

alter table public.task_completion_points enable row level security;
revoke all on public.task_completion_points from public, anon, authenticated;
grant select on public.task_completion_points to authenticated;

drop policy if exists "Members read their completion points" on public.task_completion_points;
create policy "Members read their completion points"
  on public.task_completion_points for select to authenticated
  using (member_id = (select auth.uid()));

create or replace function public.get_my_completion_points()
returns bigint
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(sum(points), 0)
  from public.task_completion_points
  where member_id = (select auth.uid());
$$;

revoke execute on function public.get_my_completion_points() from public, anon;
grant execute on function public.get_my_completion_points() to authenticated;

create or replace function public.award_task_completion_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
begin
  if lower(coalesce(new.status, '')) not in ('completed', 'complete', 'done')
    or lower(coalesce(old.status, '')) in ('completed', 'complete', 'done')
    or actor_id is null
  then
    return new;
  end if;

  if not exists (
    select 1 from public.profiles where id = actor_id and role = 'team_lead'
  ) then
    raise exception 'Only a team lead can complete a task.' using errcode = '42501';
  end if;

  -- The task update holds a row lock. A reopened task keeps its original awards.
  if not exists (select 1 from public.task_completion_points where task_id = new.id) then
    insert into public.task_completion_points (task_id, member_id)
    select new.id, participant.member_id
    from (
      select new.handler_id as member_id
      union
      select c.member_id from public.task_collaborators as c where c.task_id = new.id
    ) as participant
    where participant.member_id is not null
    on conflict (task_id, member_id) do nothing;
  end if;

  return new;
end;
$$;

revoke execute on function public.award_task_completion_points() from public, anon, authenticated;

drop trigger if exists award_task_completion_points on public.tasks;
create trigger award_task_completion_points
after update of status on public.tasks
for each row execute function public.award_task_completion_points();
