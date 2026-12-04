drop policy if exists "Team leads delete tasks" on public.tasks;

create policy "Team leads delete tasks"
on public.tasks
for delete
to authenticated
using (
  exists (
    select 1
    from public.profiles
    where id = (select auth.uid())
      and role = 'team_lead'
  )
);
