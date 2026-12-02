-- Razi's Pizza back end (Supabase).
-- Run once: Supabase dashboard → SQL Editor → New query → paste this file → Run.
-- Safe to re-run: every statement is idempotent.
--
-- What it creates
--   catalog        one row holding the live menu, prices and settings (JSON). Everyone can read it;
--                  only staff can publish it (via publish_catalog).
--   orders         every order placed on the website. Customers can never read the table; they
--                  insert through place_order and read their own order's status through order_status
--                  using a secret tracking token only their phone knows.
--   staff          signed-in users who may see orders and edit the menu (role owner or staff).
--   staff_invites  emails the owner has approved; they become staff once they sign in.
--   menu-photos    public storage bucket for menu photos uploaded from the staff dashboard.

-- ───────────────────────────── tables ─────────────────────────────

create table if not exists public.catalog (
  id         int primary key default 1 check (id = 1),
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by text
);

create table if not exists public.staff (
  user_id    uuid primary key references auth.users (id) on delete cascade,
  email      text not null,
  role       text not null default 'staff' check (role in ('owner', 'staff')),
  created_at timestamptz not null default now()
);

create table if not exists public.staff_invites (
  email      text primary key check (email = lower(email)),
  role       text not null default 'staff' check (role in ('owner', 'staff')),
  invited_by text,
  created_at timestamptz not null default now()
);

create table if not exists public.orders (
  ref               text primary key check (ref ~ '^[A-Z]{1,4}-[0-9]{6}-[A-Z0-9]{5}$'),
  created_at        timestamptz not null default now(),   -- server time, never the phone's clock
  client_created_at timestamptz,
  status            text not null default 'new'
                    check (status in ('new','accepted','preparing','ready','out_for_delivery','completed','cancelled')),
  phone             text not null check (phone ~ '^[0-9]{8,15}$'),
  customer          jsonb not null check (jsonb_typeof(customer) = 'object'),
  cart              jsonb not null check (jsonb_typeof(cart) = 'array'),   -- ids and choices only, used to re-price
  lines             jsonb not null check (jsonb_typeof(lines) = 'array'),  -- as priced by the customer's browser
  totals            jsonb not null check (jsonb_typeof(totals) = 'object'),
  verified          boolean not null default false,  -- true once staff re-priced it from the live menu
  message           text not null default '',
  track_token       uuid not null,
  status_history    jsonb not null default '[]'::jsonb,
  updated_at        timestamptz not null default now()
);

create index if not exists orders_created_at_idx on public.orders (created_at desc);
create index if not exists orders_phone_created_idx on public.orders (phone, created_at desc);

alter table public.catalog       enable row level security;
alter table public.staff         enable row level security;
alter table public.staff_invites enable row level security;
alter table public.orders        enable row level security;

-- ───────────────────────────── helpers ─────────────────────────────

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid())
$$;

create or replace function public.is_owner() returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.staff where user_id = auth.uid() and role = 'owner')
$$;

-- ───────────────────────────── policies ─────────────────────────────
-- Writes to every table go through the functions below, so there are only read policies.

drop policy if exists "menu is public" on public.catalog;
create policy "menu is public" on public.catalog for select to anon, authenticated using (true);

drop policy if exists "staff read orders" on public.orders;
create policy "staff read orders" on public.orders for select to authenticated using (public.is_staff());

drop policy if exists "staff read staff" on public.staff;
create policy "staff read staff" on public.staff for select to authenticated using (public.is_staff());

drop policy if exists "staff read invites" on public.staff_invites;
create policy "staff read invites" on public.staff_invites for select to authenticated using (public.is_staff());

-- Belt and braces: no direct writes from the website, whatever the default grants are.
revoke insert, update, delete, truncate on public.catalog, public.orders, public.staff, public.staff_invites from anon, authenticated;

-- ───────────────────────────── customers ─────────────────────────────

-- Called by the website when a customer places an order. Prices sent by the browser are stored
-- for reference only: staff re-price every order from the live menu before accepting it.
create or replace function public.place_order(
  p_ref text, p_token uuid, p_customer jsonb, p_cart jsonb, p_lines jsonb, p_totals jsonb,
  p_message text default '', p_client_created_at timestamptz default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_phone text := coalesce(p_customer ->> 'phone', '');
  v_name  text := btrim(coalesce(p_customer ->> 'name', ''));
  v_existing public.orders;
begin
  if p_ref is null or p_ref !~ '^[A-Z]{1,4}-[0-9]{6}-[A-Z0-9]{5}$' then raise exception 'invalid_ref' using errcode = '22023'; end if;
  if p_token is null then raise exception 'invalid_token' using errcode = '22023'; end if;
  if jsonb_typeof(p_customer) is distinct from 'object' or jsonb_typeof(p_cart) is distinct from 'array'
     or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_typeof(p_totals) is distinct from 'object' then
    raise exception 'invalid_payload' using errcode = '22023';
  end if;
  if jsonb_array_length(p_cart) not between 1 and 50 or jsonb_array_length(p_lines) <> jsonb_array_length(p_cart)
     or octet_length(p_customer::text) > 4000 or octet_length(p_cart::text) > 20000
     or octet_length(p_lines::text) > 40000 or octet_length(coalesce(p_message, '')) > 10000 then
    raise exception 'payload_too_large' using errcode = '22023';
  end if;
  if v_phone !~ '^[0-9]{8,15}$' then raise exception 'invalid_phone' using errcode = '22023'; end if;
  if length(v_name) not between 1 and 60 then raise exception 'invalid_name' using errcode = '22023'; end if;
  if coalesce(p_customer ->> 'orderType', '') not in ('pickup', 'delivery') then raise exception 'invalid_order_type' using errcode = '22023'; end if;
  if jsonb_typeof(p_totals -> 'total') is distinct from 'number' then raise exception 'invalid_totals' using errcode = '22023'; end if;

  -- Retries from a flaky connection send the same ref + token: return the saved order.
  select * into v_existing from public.orders where ref = p_ref;
  if found then
    if v_existing.track_token = p_token then
      return jsonb_build_object('ref', v_existing.ref, 'status', v_existing.status, 'created_at', v_existing.created_at);
    end if;
    raise exception 'ref_taken' using errcode = '23505';
  end if;

  -- Simple abuse limits: 5 orders per phone per 10 minutes, 60 orders per minute overall.
  if (select count(*) from public.orders where phone = v_phone and created_at > now() - interval '10 minutes') >= 5
     or (select count(*) from public.orders where created_at > now() - interval '1 minute') >= 60 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;

  insert into public.orders (ref, client_created_at, phone, customer, cart, lines, totals, message, track_token, status_history)
  values (p_ref, p_client_created_at, v_phone, p_customer, p_cart, p_lines, p_totals, coalesce(p_message, ''), p_token,
          jsonb_build_array(jsonb_build_object('status', 'new', 'at', now())));

  return jsonb_build_object('ref', p_ref, 'status', 'new', 'created_at', now());
end $$;

-- Lets a customer follow their own order. Needs the secret token stored on their phone.
create or replace function public.order_status(p_ref text, p_token uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('ref', o.ref, 'status', o.status, 'status_history', o.status_history,
                            'verified', o.verified, 'totals', case when o.verified then o.totals end)
  from public.orders o where o.ref = p_ref and o.track_token = p_token
$$;

-- ───────────────────────────── staff ─────────────────────────────

-- Change an order's status. When staff accept an unverified order, the dashboard passes the lines and
-- totals re-priced from the live menu, and those replace the customer's figures.
create or replace function public.set_order_status(p_ref text, p_status text, p_lines jsonb default null, p_totals jsonb default null)
returns public.orders
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_row public.orders;
  v_email text := coalesce((select email from public.staff where user_id = auth.uid()), '');
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = '42501'; end if;
  if p_status not in ('new','accepted','preparing','ready','out_for_delivery','completed','cancelled') then
    raise exception 'invalid_status' using errcode = '22023';
  end if;
  if (p_lines is null) <> (p_totals is null)
     or (p_lines is not null and (jsonb_typeof(p_lines) <> 'array' or jsonb_typeof(p_totals) <> 'object')) then
    raise exception 'invalid_reprice' using errcode = '22023';
  end if;
  update public.orders set
    status = p_status,
    lines = coalesce(p_lines, lines),
    totals = coalesce(p_totals, totals),
    verified = verified or p_totals is not null,
    status_history = status_history || jsonb_build_array(jsonb_build_object('status', p_status, 'at', now(), 'by', v_email)),
    updated_at = now()
  where ref = p_ref
  returning * into v_row;
  if not found then raise exception 'order_not_found' using errcode = 'P0002'; end if;
  return v_row;
end $$;

-- Publish the whole menu. p_expected is the updated_at the editor loaded, so two people editing at
-- once can't silently overwrite each other (null = first publish / force).
create or replace function public.publish_catalog(p_data jsonb, p_expected timestamptz default null) returns timestamptz
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_current timestamptz;
  v_now timestamptz := clock_timestamp();
begin
  if not public.is_staff() then raise exception 'not_staff' using errcode = '42501'; end if;
  if jsonb_typeof(p_data) is distinct from 'object' or jsonb_typeof(p_data -> 'settings') is distinct from 'object'
     or jsonb_typeof(p_data -> 'products') is distinct from 'array' or jsonb_typeof(p_data -> 'categories') is distinct from 'array' then
    raise exception 'invalid_catalog' using errcode = '22023';
  end if;
  if octet_length(p_data::text) > 1500000 then raise exception 'catalog_too_large' using errcode = '22023'; end if;
  select updated_at into v_current from public.catalog where id = 1 for update;
  if found and p_expected is not null and v_current <> p_expected then
    raise exception 'catalog_conflict' using errcode = '40001';
  end if;
  insert into public.catalog (id, data, updated_at, updated_by)
  values (1, p_data, v_now, (select email from public.staff where user_id = auth.uid()))
  on conflict (id) do update set data = excluded.data, updated_at = excluded.updated_at, updated_by = excluded.updated_by;
  return v_now;
end $$;

-- Who am I? Also turns an approved invite into a staff membership once the email is confirmed.
-- Returns 'owner', 'staff', 'unclaimed' (no staff exist yet: the first person may become owner) or null.
create or replace function public.my_role() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_email text;
  v_confirmed boolean;
  v_role text;
begin
  if v_uid is null then return null; end if;
  select role into v_role from public.staff where user_id = v_uid;
  if found then return v_role; end if;
  select lower(email), email_confirmed_at is not null into v_email, v_confirmed from auth.users where id = v_uid;
  if v_confirmed then
    delete from public.staff_invites where email = v_email returning role into v_role;
    if v_role is not null then
      insert into public.staff (user_id, email, role) values (v_uid, v_email, v_role);
      return v_role;
    end if;
  end if;
  if not exists (select 1 from public.staff) then return 'unclaimed'; end if;
  return null;
end $$;

-- The very first signed-in user becomes the owner. Does nothing once any staff exist.
create or replace function public.claim_owner() returns text
language plpgsql volatile security definer set search_path = '' as $$
declare v_email text;
begin
  if auth.uid() is null then raise exception 'not_signed_in' using errcode = '42501'; end if;
  lock table public.staff in exclusive mode;
  if exists (select 1 from public.staff) then raise exception 'already_claimed' using errcode = '42501'; end if;
  select lower(email) into v_email from auth.users where id = auth.uid();
  insert into public.staff (user_id, email, role) values (auth.uid(), coalesce(v_email, ''), 'owner');
  return 'owner';
end $$;

-- Owner approves an email. If that person already has a confirmed account they become staff at once.
create or replace function public.invite_staff(p_email text, p_role text default 'staff') returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_uid uuid;
begin
  if not public.is_owner() then raise exception 'not_owner' using errcode = '42501'; end if;
  if v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then raise exception 'invalid_email' using errcode = '22023'; end if;
  if p_role not in ('owner', 'staff') then raise exception 'invalid_role' using errcode = '22023'; end if;
  select id into v_uid from auth.users where lower(email) = v_email and email_confirmed_at is not null;
  if v_uid is not null then
    insert into public.staff (user_id, email, role) values (v_uid, v_email, p_role)
    on conflict (user_id) do update set role = excluded.role;
    return 'added';
  end if;
  insert into public.staff_invites (email, role, invited_by)
  values (v_email, p_role, (select email from public.staff where user_id = auth.uid()))
  on conflict (email) do update set role = excluded.role;
  return 'invited';
end $$;

create or replace function public.remove_staff(p_email text) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare v_email text := lower(btrim(coalesce(p_email, '')));
begin
  if not public.is_owner() then raise exception 'not_owner' using errcode = '42501'; end if;
  if v_email = (select email from public.staff where user_id = auth.uid()) then
    raise exception 'cannot_remove_self' using errcode = '42501';
  end if;
  delete from public.staff where email = v_email;
  delete from public.staff_invites where email = v_email;
end $$;

-- ───────────────────────────── permissions ─────────────────────────────

revoke execute on function public.place_order(text, uuid, jsonb, jsonb, jsonb, jsonb, text, timestamptz),
  public.order_status(text, uuid), public.set_order_status(text, text, jsonb, jsonb),
  public.publish_catalog(jsonb, timestamptz), public.my_role(), public.claim_owner(),
  public.invite_staff(text, text), public.remove_staff(text), public.is_staff(), public.is_owner() from public, anon;

grant execute on function public.place_order(text, uuid, jsonb, jsonb, jsonb, jsonb, text, timestamptz),
  public.order_status(text, uuid) to anon, authenticated;
grant execute on function public.set_order_status(text, text, jsonb, jsonb), public.publish_catalog(jsonb, timestamptz),
  public.my_role(), public.claim_owner(), public.invite_staff(text, text), public.remove_staff(text),
  public.is_staff(), public.is_owner() to authenticated;

-- ───────────────────────────── live updates ─────────────────────────────
-- The staff dashboard listens for new and changed orders (row security still applies).

do $$ begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'orders') then
    alter publication supabase_realtime add table public.orders;
  end if;
end $$;

-- ───────────────────────────── menu photos ─────────────────────────────

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('menu-photos', 'menu-photos', true, 2097152, array['image/webp', 'image/jpeg', 'image/png'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "staff upload menu photos" on storage.objects;
create policy "staff upload menu photos" on storage.objects for insert to authenticated
  with check (bucket_id = 'menu-photos' and public.is_staff());

drop policy if exists "staff replace menu photos" on storage.objects;
create policy "staff replace menu photos" on storage.objects for update to authenticated
  using (bucket_id = 'menu-photos' and public.is_staff());

drop policy if exists "staff delete menu photos" on storage.objects;
create policy "staff delete menu photos" on storage.objects for delete to authenticated
  using (bucket_id = 'menu-photos' and public.is_staff());
