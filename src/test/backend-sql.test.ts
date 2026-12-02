// @vitest-environment node
/**
 * Runs supabase/migrations/0001_backend.sql inside an in-process Postgres (PGlite) with small
 * stand-ins for Supabase's auth and storage schemas, then checks the security rules from the point
 * of view of an anonymous customer, a signed-in stranger and staff.
 */
import { PGlite } from '@electric-sql/pglite'
import migration from '../../supabase/migrations/0001_backend.sql?raw'
import { beforeAll, describe, expect, it } from 'vitest'

const SUPABASE_STUBS = `
  create role anon nologin; create role authenticated nologin;
  create schema auth;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz);
  create function auth.uid() returns uuid language sql stable as
    $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create schema storage;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id serial primary key, bucket_id text, name text);
  alter table storage.objects enable row level security;
  create publication supabase_realtime;
  grant usage on schema public, auth, storage to anon, authenticated;
  alter default privileges in schema public grant select, insert, update, delete on tables to anon, authenticated;
  grant insert, select on storage.objects to authenticated;
  grant usage on sequence storage.objects_id_seq to authenticated;
`
const OWNER = '00000000-0000-0000-0000-00000000000a'
const COOK = '00000000-0000-0000-0000-00000000000b'
const STRANGER = '00000000-0000-0000-0000-00000000000c'
const TOKEN = '11111111-1111-1111-1111-111111111111'

let db: PGlite

/** Run SQL as a Supabase role; uid simulates the signed-in user. */
async function as<T = Record<string, unknown>>(role: 'anon' | 'authenticated', uid: string | null, sql: string, params: unknown[] = []) {
  await db.exec(`reset role; select set_config('request.jwt.claim.sub', '${uid ?? ''}', false); set role ${role};`)
  try {
    return (await db.query<T>(sql, params)).rows
  } finally {
    await db.exec('reset role;')
  }
}
const fails = (p: Promise<unknown>, msg: RegExp) => expect(p).rejects.toThrow(msg)

const customer = (phone = '233241234567') => ({ name: 'Ama Mensah', phone, orderType: 'pickup', zoneId: '', address: '', landmark: '', instructions: '', paymentMethod: 'cash_pickup', promoCode: '' })
const cart = [{ lineId: 'a', productId: 'pepperoni', quantity: 1, notes: '', pizza: { sizeId: 'M', crustId: 'regular', addedToppings: [], removedToppings: [], cheese: 'regular' } }]
const lines = [{ productId: 'pepperoni', name: 'Pepperoni', quantity: 1, unitPrice: 10500, lineTotal: 10500, details: [], notes: '' }]
const totals = { subtotal: 10500, discount: 0, delivery: 0, tax: 0, total: 100 } // a "tampered" total
const place = (ref: string, opts: { token?: string; phone?: string; c?: object; cart?: unknown[]; lines?: unknown[] } = {}) =>
  as('anon', null, 'select public.place_order($1, $2, $3, $4, $5, $6, $7) as r',
    [ref, opts.token ?? TOKEN, JSON.stringify(opts.c ?? customer(opts.phone)), JSON.stringify(opts.cart ?? cart), JSON.stringify(opts.lines ?? lines), JSON.stringify(totals), 'NEW ORDER'])

beforeAll(async () => {
  db = new PGlite()
  await db.exec(SUPABASE_STUBS)
  await db.exec(migration)
  await db.exec(migration) // re-running must be safe
  await db.query(`insert into auth.users values ($1, 'Owner@Example.com', now()), ($2, 'cook@example.com', null), ($3, 'stranger@example.com', now())`, [OWNER, COOK, STRANGER])
}, 60_000)

describe('back-end database rules', () => {
  it('lets the first signed-in person become owner, once', async () => {
    expect((await as('anon', null, 'select public.order_status($1, $2) as r', ['RP-261201-AAAAA', TOKEN]))[0]).toEqual({ r: null })
    await fails(as('anon', null, 'select public.my_role()'), /permission denied/)
    expect((await as('authenticated', OWNER, 'select public.my_role() as r'))[0].r).toBe('unclaimed')
    expect((await as('authenticated', OWNER, 'select public.claim_owner() as r'))[0].r).toBe('owner')
    await fails(as('authenticated', STRANGER, 'select public.claim_owner()'), /already_claimed/)
    expect((await as('authenticated', STRANGER, 'select public.my_role() as r'))[0].r).toBeNull()
    expect((await as('authenticated', OWNER, 'select email from public.staff'))[0].email).toBe('owner@example.com')
  })

  it('publishes the menu for everyone to read, staff only, with conflict detection', async () => {
    const menu = JSON.stringify({ settings: { name: "Razi's Pizza" }, products: [], categories: [] })
    await fails(as('authenticated', STRANGER, 'select public.publish_catalog($1)', [menu]), /not_staff/)
    await fails(as('anon', null, 'select public.publish_catalog($1)', [menu]), /permission denied/)
    await fails(as('anon', null, `insert into public.catalog (id, data) values (1, '{}')`), /permission denied/)
    await fails(as('authenticated', OWNER, 'select public.publish_catalog($1)', ['{"products": []}']), /invalid_catalog/)
    const [{ at }] = await as<{ at: string }>('authenticated', OWNER, 'select public.publish_catalog($1)::text as at', [menu])
    const read = await as<{ data: { settings: { name: string } } }>('anon', null, 'select data from public.catalog')
    expect(read[0].data.settings.name).toBe("Razi's Pizza")
    await as('authenticated', OWNER, 'select public.publish_catalog($1, $2)', [menu, at])
    await fails(as('authenticated', OWNER, 'select public.publish_catalog($1, $2)', [menu, at]), /catalog_conflict/)
  })

  it('accepts valid orders from anonymous customers and rejects bad ones', async () => {
    expect((await place('RP-261201-AAAAA'))[0].r).toMatchObject({ ref: 'RP-261201-AAAAA', status: 'new' })
    expect((await place('RP-261201-AAAAA'))[0].r).toMatchObject({ ref: 'RP-261201-AAAAA' }) // retry is idempotent
    await fails(place('RP-261201-AAAAA', { token: '22222222-2222-2222-2222-222222222222' }), /ref_taken/)
    await fails(place('bad ref'), /invalid_ref/)
    await fails(place('RP-261201-BBBBB', { phone: '024 123' }), /invalid_phone/)
    await fails(place('RP-261201-BBBBB', { c: { ...customer(), name: '' } }), /invalid_name/)
    await fails(place('RP-261201-BBBBB', { c: { ...customer(), orderType: 'teleport' } }), /invalid_order_type/)
    await fails(place('RP-261201-BBBBB', { cart: [] }), /payload_too_large/)
    await fails(place('RP-261201-BBBBB', { lines: [...lines, ...lines] }), /payload_too_large/)
    await fails(as('anon', null, `insert into public.orders (ref, phone, customer, cart, lines, totals, track_token) values ('RP-261201-CCCCC', '233241234567', '{}', '[]', '[]', '{}', $1)`, [TOKEN]), /permission denied/)
  })

  it('rate-limits one phone number', async () => {
    for (const t of ['B', 'C', 'D', 'E']) await place(`RP-261201-${t.repeat(5)}`, { phone: '233200000001' })
    await place('RP-261201-FFFFF', { phone: '233200000001' })
    await fails(place('RP-261201-GGGGG', { phone: '233200000001' }), /rate_limited/)
    await place('RP-261201-HHHHH', { phone: '233200000002' }) // other customers are unaffected
  })

  it('hides orders from customers and strangers but shows them to staff', async () => {
    expect(await as('anon', null, 'select * from public.orders')).toEqual([])
    expect(await as('authenticated', STRANGER, 'select * from public.orders')).toEqual([])
    expect((await as('authenticated', OWNER, 'select ref from public.orders')).length).toBe(7)
    await fails(as('authenticated', OWNER, `update public.orders set status = 'completed'`), /permission denied/)
  })

  it('lets staff move an order along and re-price it, and the customer follow it with their token', async () => {
    await fails(as('authenticated', STRANGER, `select public.set_order_status('RP-261201-AAAAA', 'accepted')`), /not_staff/)
    await fails(as('authenticated', OWNER, `select public.set_order_status('RP-261201-AAAAA', 'eaten')`), /invalid_status/)
    await fails(as('authenticated', OWNER, `select public.set_order_status('RP-261201-ZZZZZ', 'accepted')`), /order_not_found/)
    const fixed = { ...totals, total: 10500 }
    const [row] = await as<{ status: string; verified: boolean; totals: { total: number } }>('authenticated', OWNER,
      `select * from public.set_order_status('RP-261201-AAAAA', 'accepted', $1, $2)`, [JSON.stringify(lines), JSON.stringify(fixed)])
    expect(row).toMatchObject({ status: 'accepted', verified: true, totals: { total: 10500 } })

    const [{ r }] = await as<{ r: { status: string; totals: { total: number }; status_history: { status: string; by?: string }[] } }>('anon', null,
      'select public.order_status($1, $2) as r', ['RP-261201-AAAAA', TOKEN])
    expect(r.status).toBe('accepted')
    expect(r.totals.total).toBe(10500)
    expect(r.status_history.map((h) => h.status)).toEqual(['new', 'accepted'])
    expect(r.status_history[1].by).toBe('owner@example.com')
    expect((await as('anon', null, 'select public.order_status($1, $2) as r', ['RP-261201-AAAAA', '33333333-3333-3333-3333-333333333333']))[0].r).toBeNull()
  })

  it('turns invites into staff only for confirmed emails, and only the owner manages staff', async () => {
    await fails(as('authenticated', STRANGER, `select public.invite_staff('x@example.com')`), /not_owner/)
    await fails(as('authenticated', OWNER, `select public.invite_staff('not-an-email')`), /invalid_email/)
    expect((await as('authenticated', OWNER, `select public.invite_staff(' Cook@Example.com ') as r`))[0].r).toBe('invited')
    expect((await as('authenticated', COOK, 'select public.my_role() as r'))[0].r).toBeNull() // email not confirmed yet
    await db.query('update auth.users set email_confirmed_at = now() where id = $1', [COOK])
    expect((await as('authenticated', COOK, 'select public.my_role() as r'))[0].r).toBe('staff')
    expect((await as('authenticated', COOK, 'select ref from public.orders')).length).toBe(7)
    await fails(as('authenticated', COOK, `select public.invite_staff('y@example.com')`), /not_owner/)
    expect((await as('authenticated', OWNER, `select public.invite_staff('stranger@example.com') as r`))[0].r).toBe('added')
    await as('authenticated', OWNER, `select public.remove_staff('stranger@example.com')`)
    expect((await as('authenticated', STRANGER, 'select public.my_role() as r'))[0].r).toBeNull()
    await fails(as('authenticated', OWNER, `select public.remove_staff('owner@example.com')`), /cannot_remove_self/)
  })

  it('lets only staff upload menu photos and streams orders to the live-updates channel', async () => {
    await as('authenticated', COOK, `insert into storage.objects (bucket_id, name) values ('menu-photos', 'a.webp')`)
    await fails(as('authenticated', STRANGER, `insert into storage.objects (bucket_id, name) values ('menu-photos', 'b.webp')`), /row-level security/)
    await fails(as('authenticated', COOK, `insert into storage.objects (bucket_id, name) values ('other', 'c.webp')`), /row-level security/)
    expect((await db.query(`select public from storage.buckets where id = 'menu-photos'`)).rows).toEqual([{ public: true }])
    expect((await db.query(`select tablename from pg_publication_tables where pubname = 'supabase_realtime'`)).rows).toEqual([{ tablename: 'orders' }])
  })
})
