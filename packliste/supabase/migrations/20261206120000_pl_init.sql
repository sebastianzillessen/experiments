-- =========================================================================
-- Packliste — families, logins, roles and the synced family data.
--
-- Lives in the SAME Supabase project as Salärli and the Familienplaner, so
-- one login works in all three apps. Permissions stay per app: everything
-- here is prefixed `pl_`, and a membership in a Packliste family says nothing
-- about Salärli households or Planner families. An account can be a member
-- of several Packliste families, with its own role in each.
--
-- Roles:
--   owner  — everything, including invites, roles and removing members.
--   editor — edits template, trips and people; ticks items off.
--   viewer — read-only.
--
-- The app is local-first: the browser keeps the family's data in
-- localStorage and syncs the whole family as one JSON document
-- (`pl_families.data`), last write wins by `data_changed_at`. That keeps the
-- existing offline behaviour and needs no table per entity.
-- =========================================================================

do $$ begin
  create type public.pl_role as enum ('owner', 'editor', 'viewer');
exception when duplicate_object then null; end $$;

create table if not exists public.pl_families (
  -- Supplied by the client: a family that so far lived only in one browser
  -- keeps its id, so the ids inside its data stay valid.
  id uuid primary key,
  name text not null,
  data jsonb not null default '{}'::jsonb,
  data_changed_at timestamptz,
  updated_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.pl_memberships (
  family_id uuid not null references public.pl_families(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.pl_role not null,
  created_at timestamptz not null default now(),
  primary key (family_id, user_id)
);
create index if not exists pl_memberships_user_idx on public.pl_memberships (user_id);

create table if not exists public.pl_invites (
  id uuid primary key default gen_random_uuid(),
  family_id uuid not null references public.pl_families(id) on delete cascade,
  role public.pl_role not null,
  token text not null unique,
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  accepted_at timestamptz
);

-- =========================================================================
-- HELPERS
-- =========================================================================

-- Security definer so policies on pl_memberships can call it without
-- recursing into their own RLS.
create or replace function public.pl_role_in(f uuid)
returns public.pl_role
language sql
stable
security definer
set search_path = public
as $$
  select role from public.pl_memberships
  where family_id = f and user_id = auth.uid()
$$;

revoke all on function public.pl_role_in(uuid) from public;
grant execute on function public.pl_role_in(uuid) to authenticated;

-- =========================================================================
-- ROW LEVEL SECURITY
-- Reads are open to members; every write goes through the RPCs below.
-- =========================================================================

alter table public.pl_families    enable row level security;
alter table public.pl_memberships enable row level security;
alter table public.pl_invites     enable row level security;

drop policy if exists "pl members read family" on public.pl_families;
create policy "pl members read family" on public.pl_families for select
  using (public.pl_role_in(id) is not null);

drop policy if exists "pl members read memberships" on public.pl_memberships;
create policy "pl members read memberships" on public.pl_memberships for select
  using (public.pl_role_in(family_id) is not null);

drop policy if exists "pl owner reads invites" on public.pl_invites;
create policy "pl owner reads invites" on public.pl_invites for select
  using (public.pl_role_in(family_id) = 'owner');

-- =========================================================================
-- RPCs
-- =========================================================================

-- The caller's families with their role in each.
create or replace function public.pl_my_families()
returns table (family_id uuid, name text, role public.pl_role, data_changed_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select f.id, f.name, m.role, f.data_changed_at
  from public.pl_memberships m
  join public.pl_families f on f.id = m.family_id
  where m.user_id = auth.uid()
  order by f.name
$$;

revoke all on function public.pl_my_families() from public;
grant execute on function public.pl_my_families() to authenticated;

-- Creates a family (or uploads one that so far lived in one browser) and
-- makes the caller its owner. Not an auth.users trigger: signing up for
-- another app must not create an empty packing list.
create or replace function public.pl_create_family(
  p_id uuid,
  p_name text,
  p_data jsonb default '{}'::jsonb,
  p_changed_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;
  if p_id is null or v_name is null then
    raise exception 'Id and name required' using errcode = '22023';
  end if;
  if exists (select 1 from public.pl_families where id = p_id) then
    -- Same id twice means the family was already uploaded, typically from a
    -- second browser that got it through the old sync code.
    if public.pl_role_in(p_id) is not null then
      return p_id;
    end if;
    raise exception 'Family already exists' using errcode = '23505';
  end if;

  insert into public.pl_families (id, name, data, data_changed_at, updated_by)
    values (p_id, v_name, coalesce(p_data, '{}'::jsonb), coalesce(p_changed_at, now()), auth.uid());
  insert into public.pl_memberships (family_id, user_id, role)
    values (p_id, auth.uid(), 'owner');
  return p_id;
end;
$$;

revoke all on function public.pl_create_family(uuid, text, jsonb, timestamptz) from public;
grant execute on function public.pl_create_family(uuid, text, jsonb, timestamptz) to authenticated;

create or replace function public.pl_get_family(p_family_id uuid)
returns table (name text, role public.pl_role, data jsonb, data_changed_at timestamptz)
language sql
stable
security definer
set search_path = public
as $$
  select f.name, m.role, f.data, f.data_changed_at
  from public.pl_families f
  join public.pl_memberships m on m.family_id = f.id and m.user_id = auth.uid()
  where f.id = p_family_id
$$;

revoke all on function public.pl_get_family(uuid) from public;
grant execute on function public.pl_get_family(uuid) to authenticated;

-- Last write wins: an older snapshot never replaces a newer one. Returns the
-- stored timestamp, so the client can tell whether it has to pull.
create or replace function public.pl_save_family(
  p_family_id uuid,
  p_data jsonb,
  p_changed_at timestamptz,
  p_name text default null
)
returns table (applied boolean, data_changed_at timestamptz)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_role public.pl_role := public.pl_role_in(p_family_id);
  v_name text := nullif(btrim(coalesce(p_name, '')), '');
  v_stored timestamptz;
begin
  if v_role is null or v_role = 'viewer' then
    raise exception 'No write access to this family' using errcode = '42501';
  end if;
  if p_data is null or p_changed_at is null then
    raise exception 'Data and timestamp required' using errcode = '22023';
  end if;

  update public.pl_families f
    set data = p_data,
        data_changed_at = p_changed_at,
        -- Renaming is the owner's call; an editor's snapshot keeps the name.
        name = case when v_role = 'owner' and v_name is not null then v_name else f.name end,
        updated_by = auth.uid(),
        updated_at = now()
    where f.id = p_family_id
      and (f.data_changed_at is null or f.data_changed_at < p_changed_at);

  if found then
    return query select true, p_changed_at;
  else
    select f.data_changed_at into v_stored from public.pl_families f where f.id = p_family_id;
    return query select false, v_stored;
  end if;
end;
$$;

revoke all on function public.pl_save_family(uuid, jsonb, timestamptz, text) from public;
grant execute on function public.pl_save_family(uuid, jsonb, timestamptz, text) to authenticated;

-- Members with their login, for the family screen. A function rather than a
-- view because clients cannot read auth.users.
create or replace function public.pl_family_members(p_family_id uuid)
returns table (user_id uuid, role public.pl_role, email text, full_name text, created_at timestamptz)
language plpgsql
stable
security definer
set search_path = public
as $$
begin
  if public.pl_role_in(p_family_id) is null then
    raise exception 'Not a member of this family' using errcode = '42501';
  end if;
  return query
    select m.user_id, m.role, u.email::text, (u.raw_user_meta_data->>'full_name')::text, m.created_at
    from public.pl_memberships m
    join auth.users u on u.id = m.user_id
    where m.family_id = p_family_id
    order by m.created_at;
end;
$$;

revoke all on function public.pl_family_members(uuid) from public;
grant execute on function public.pl_family_members(uuid) to authenticated;

-- A family always keeps at least one owner.
create or replace function public.pl_set_member_role(p_family_id uuid, p_user_id uuid, p_role public.pl_role)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if public.pl_role_in(p_family_id) is distinct from 'owner' then
    raise exception 'Only an owner can change roles' using errcode = '42501';
  end if;
  if p_role <> 'owner' and not exists (
    select 1 from public.pl_memberships
    where family_id = p_family_id and role = 'owner' and user_id <> p_user_id
  ) then
    raise exception 'A family needs at least one owner' using errcode = '23514';
  end if;
  update public.pl_memberships set role = p_role
    where family_id = p_family_id and user_id = p_user_id;
end;
$$;

revoke all on function public.pl_set_member_role(uuid, uuid, public.pl_role) from public;
grant execute on function public.pl_set_member_role(uuid, uuid, public.pl_role) to authenticated;

-- An owner removes anyone; everyone can leave. The last owner cannot leave
-- while others remain; when nobody else is left the family is deleted.
create or replace function public.pl_remove_member(p_family_id uuid, p_user_id uuid)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_caller_role public.pl_role := public.pl_role_in(p_family_id);
begin
  if v_caller_role is null then
    raise exception 'Not a member of this family' using errcode = '42501';
  end if;
  if p_user_id <> auth.uid() and v_caller_role <> 'owner' then
    raise exception 'Only an owner can remove members' using errcode = '42501';
  end if;

  if not exists (
    select 1 from public.pl_memberships where family_id = p_family_id and user_id <> p_user_id
  ) then
    delete from public.pl_families where id = p_family_id;
    return;
  end if;

  if not exists (
    select 1 from public.pl_memberships
    where family_id = p_family_id and role = 'owner' and user_id <> p_user_id
  ) then
    raise exception 'A family needs at least one owner' using errcode = '23514';
  end if;

  delete from public.pl_memberships where family_id = p_family_id and user_id = p_user_id;
end;
$$;

revoke all on function public.pl_remove_member(uuid, uuid) from public;
grant execute on function public.pl_remove_member(uuid, uuid) to authenticated;

-- Invite by link (…?invite=<token>), single use. gen_random_uuid() rather
-- than pgcrypto: on Supabase pgcrypto lives outside this search_path (see
-- kinderbetreuung-lohn 20260806100000).
create or replace function public.pl_create_link_invite(p_family_id uuid, p_role public.pl_role)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_token text;
begin
  if public.pl_role_in(p_family_id) is distinct from 'owner' then
    raise exception 'Only an owner can invite' using errcode = '42501';
  end if;
  v_token := replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '');
  insert into public.pl_invites (family_id, role, token, invited_by)
    values (p_family_id, p_role, v_token, auth.uid());
  return v_token;
end;
$$;

revoke all on function public.pl_create_link_invite(uuid, public.pl_role) from public;
grant execute on function public.pl_create_link_invite(uuid, public.pl_role) to authenticated;

-- Callable before sign-in so the login screen can name the family. Discloses
-- only the name of a family whose secret token the caller already holds.
create or replace function public.pl_invite_info(p_token text)
returns table (family_name text, role public.pl_role)
language sql
stable
security definer
set search_path = public
as $$
  select f.name, i.role
  from public.pl_invites i
  join public.pl_families f on f.id = i.family_id
  where i.token = p_token and i.accepted_at is null
$$;

revoke all on function public.pl_invite_info(text) from public;
grant execute on function public.pl_invite_info(text) to anon, authenticated;

-- An existing member keeps the higher of the two roles.
create or replace function public.pl_accept_invite(p_token text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_invite public.pl_invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Not authenticated' using errcode = '28000';
  end if;

  select * into v_invite from public.pl_invites
  where token = p_token and accepted_at is null
  for update;
  if v_invite.id is null then
    return null;
  end if;

  insert into public.pl_memberships (family_id, user_id, role)
    values (v_invite.family_id, auth.uid(), v_invite.role)
    on conflict (family_id, user_id) do update
      set role = least(public.pl_memberships.role, excluded.role);

  update public.pl_invites set accepted_at = now() where id = v_invite.id;
  return v_invite.family_id;
end;
$$;

revoke all on function public.pl_accept_invite(text) from public;
grant execute on function public.pl_accept_invite(text) to authenticated;
