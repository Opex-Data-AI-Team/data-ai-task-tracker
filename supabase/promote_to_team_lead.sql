-- Add a Vault secret named team_lead_access_code before installing this function.
create or replace function public.promote_to_team_lead(secret_code text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  expected_code text;
  profile_name text;
begin
  if actor_id is null then
    raise exception using errcode = '28000', message = 'Sign in is required.';
  end if;

  select secret.decrypted_secret
  into expected_code
  from vault.decrypted_secrets as secret
  where secret.name = 'team_lead_access_code'
  limit 1;

  if expected_code is null or secret_code is distinct from expected_code then
    raise exception using errcode = '42501', message = 'Invalid team lead access code.';
  end if;

  select profile.name
  into profile_name
  from public.profiles as profile
  where profile.id = actor_id;

  if not found then
    raise exception using errcode = 'P0002', message = 'Your profile could not be found.';
  end if;

  update public.profiles
  set role = 'team_lead'
  where id = actor_id;

  insert into public.activity_logs (user_id, user_name, message, type)
  values (actor_id, profile_name, 'activated Team Lead access', 'role_upgrade');
end;
$$;

revoke all on function public.promote_to_team_lead(text) from public;
revoke all on function public.promote_to_team_lead(text) from anon;
grant execute on function public.promote_to_team_lead(text) to authenticated;
