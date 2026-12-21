-- ============================================================================
-- Neon setup (runs after migrations 01–53, Supabase-only parts removed).
--
-- Neon Auth lets anyone on the web sign up, and restricted sign-up is not
-- available yet. These changes make sure a stranger who signs up gets nothing:
--   1. A new profile starts INACTIVE unless it is the very first one (the Admin).
--      The role is decided here, not by the browser.
--   2. Every access rule that was "any signed-in user" now also needs an
--      ACTIVE profile. Users can always read their own profile row.
--   3. Table and function rights go to signed-in users only; nothing is
--      granted to anonymous callers.
-- SAFE TO RE-RUN.
-- ============================================================================

-- 1. New profiles --------------------------------------------------------------
create or replace function app_profile_on_insert() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return NEW; end if;            -- backend / SQL editor
  if NEW.id is distinct from auth.uid() and not app_is_admin() then
    raise exception 'You can only create your own profile';
  end if;
  if not exists (select 1 from profiles) then               -- very first user
    NEW.role := 'Admin'; NEW.roles := array['Admin']; NEW.is_active := true;
  elsif not app_is_admin() then                              -- everyone else waits
    NEW.role := 'Workshop Assistant'; NEW.roles := array['Workshop Assistant'];
    NEW.is_active := false;
  end if;
  return NEW;
end $$;

drop trigger if exists trg_profile_on_insert on profiles;
create trigger trg_profile_on_insert before insert on profiles
  for each row execute function app_profile_on_insert();

-- 2. "Any signed-in user" rules now need an active profile ---------------------
do $$
declare p record;
begin
  for p in
    select tablename, policyname, cmd, qual, with_check
      from pg_policies
     where schemaname = 'public' and 'authenticated' = any(roles)
  loop
    if p.tablename = 'profiles' then
      if p.cmd = 'SELECT' then
        execute format('alter policy %I on public.%I using (id = auth.uid() or app_is_active())',
                       p.policyname, p.tablename);
      end if;
      continue;
    end if;
    if p.qual = 'true' then
      execute format('alter policy %I on public.%I using (app_is_active())', p.policyname, p.tablename);
    end if;
    if p.with_check = 'true' then
      execute format('alter policy %I on public.%I with check (app_is_active())', p.policyname, p.tablename);
    end if;
  end loop;
end $$;

-- 3. Rights for signed-in users only ---------------------------------------------
grant usage on schema public to authenticated;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant usage, select on sequences to authenticated;

revoke execute on all functions in schema public from public;
grant execute on all functions in schema public to authenticated;
alter default privileges in schema public revoke execute on functions from public;
alter default privileges in schema public grant execute on functions to authenticated;

revoke all on all tables in schema public from anonymous;
revoke all on schema public from anonymous;

-- ============================================================================
-- End Neon setup.
-- ============================================================================
