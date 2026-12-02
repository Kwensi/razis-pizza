/**
 * Staff-side connection to the Supabase back end (logins, orders, live updates, staff, photos).
 * Only the staff dashboard imports this, so customers never download the Supabase library.
 */
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js'
import { backendConfig } from '../lib/backend'
import type { Catalog, Order, OrderStatus } from '../lib/types'

let client: SupabaseClient | null = null

export function sb(): SupabaseClient {
  const cfg = backendConfig()
  if (!cfg) throw new Error('Back end not configured')
  client ??= createClient(cfg.url, cfg.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'pz.staff.auth' },
  })
  return client
}

const fail = (error: { message: string } | null) => { if (error) throw new Error(error.message) }

// ---------- sign in ----------

export type StaffRole = 'owner' | 'staff'

export async function currentSession(): Promise<Session | null> {
  const { data } = await sb().auth.getSession()
  return data.session
}

export function onSessionChange(cb: (s: Session | null) => void): () => void {
  const { data } = sb().auth.onAuthStateChange((_event, session) => cb(session))
  return () => data.subscription.unsubscribe()
}

export async function signIn(email: string, password: string) {
  const { error } = await sb().auth.signInWithPassword({ email: email.trim(), password })
  if (error) throw new Error(/invalid login/i.test(error.message) ? 'Wrong email or password.' : /not confirmed/i.test(error.message)
    ? 'Please confirm your email first: open the link we emailed you, then sign in.' : error.message)
}

/** Returns true when the account still needs its email confirmed. */
export async function signUp(email: string, password: string): Promise<boolean> {
  const { data, error } = await sb().auth.signUp({ email: email.trim(), password, options: { emailRedirectTo: `${location.origin}${location.pathname}` } })
  if (error) throw new Error(error.message)
  return !data.session
}

export async function signOut() {
  await sb().auth.signOut()
}

/** 'owner' | 'staff' | 'unclaimed' (no staff yet) | null (not allowed) */
export async function myRole(): Promise<StaffRole | 'unclaimed' | null> {
  const { data, error } = await sb().rpc('my_role')
  fail(error)
  return data
}

export async function claimOwner(): Promise<void> {
  const { error } = await sb().rpc('claim_owner')
  fail(error)
}

// ---------- orders ----------

export interface OrderRow {
  ref: string
  created_at: string
  status: OrderStatus
  customer: Order['customer']
  cart: NonNullable<Order['cart']>
  lines: Order['lines']
  totals: Order['totals']
  verified: boolean
  message: string
  status_history: Order['statusHistory']
}

export function rowToOrder(r: OrderRow, currency: string): Order {
  return {
    ref: r.ref, createdAt: r.created_at, status: r.status, source: 'online', customer: r.customer, lines: r.lines,
    totals: r.totals, currency, message: r.message, statusHistory: r.status_history, cart: r.cart, verified: r.verified, sync: 'sent',
  }
}

const ORDER_COLUMNS = 'ref,created_at,status,customer,cart,lines,totals,verified,message,status_history'

export async function fetchOrders(currency: string, limit = 500): Promise<Order[]> {
  const { data, error } = await sb().from('orders').select(ORDER_COLUMNS).order('created_at', { ascending: false }).limit(limit)
  fail(error)
  return (data as OrderRow[]).map((r) => rowToOrder(r, currency))
}

export async function fetchOrder(ref: string, currency: string): Promise<Order | undefined> {
  const { data, error } = await sb().from('orders').select(ORDER_COLUMNS).eq('ref', ref).maybeSingle()
  fail(error)
  return data ? rowToOrder(data as OrderRow, currency) : undefined
}

export async function updateOrderStatus(ref: string, status: OrderStatus, currency: string, reprice?: Pick<Order, 'lines' | 'totals'>): Promise<Order> {
  const { data, error } = await sb().rpc('set_order_status', {
    p_ref: ref, p_status: status, p_lines: reprice?.lines ?? null, p_totals: reprice?.totals ?? null,
  })
  fail(error)
  return rowToOrder(data as OrderRow, currency)
}

/** Calls back with every new or changed order until the returned function is called. */
export function subscribeOrders(currency: string, cb: (order: Order, change: 'INSERT' | 'UPDATE') => void): () => void {
  const channel = sb()
    .channel(`orders-feed-${Math.random().toString(36).slice(2)}`)
    .on('postgres_changes', { event: '*', schema: 'public', table: 'orders' }, (payload) => {
      if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') cb(rowToOrder(payload.new as OrderRow, currency), payload.eventType)
    })
    .subscribe()
  return () => { sb().removeChannel(channel) }
}

// ---------- menu ----------

/** Publishes the whole menu; `expected` is the version this device loaded (conflict check). */
export async function publishCatalog(catalog: Catalog, expected: string | null): Promise<string> {
  const { data, error } = await sb().rpc('publish_catalog', { p_data: catalog, p_expected: expected })
  fail(error)
  return data as string
}

/** Uploads a menu photo and returns its public URL. */
export async function uploadMenuPhoto(blob: Blob, name: string): Promise<string> {
  const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/png' ? 'png' : 'jpg'
  const path = `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'photo'}-${Date.now()}.${ext}`
  const { error } = await sb().storage.from('menu-photos').upload(path, blob, { contentType: blob.type, cacheControl: '31536000', upsert: false })
  fail(error)
  return sb().storage.from('menu-photos').getPublicUrl(path).data.publicUrl
}

// ---------- staff ----------

export interface StaffMember { email: string; role: StaffRole; pending: boolean }

export async function listStaff(): Promise<StaffMember[]> {
  const [members, invites] = await Promise.all([
    sb().from('staff').select('email,role').order('created_at'),
    sb().from('staff_invites').select('email,role').order('created_at'),
  ])
  fail(members.error); fail(invites.error)
  return [
    ...(members.data ?? []).map((m) => ({ ...m, pending: false }) as StaffMember),
    ...(invites.data ?? []).map((m) => ({ ...m, pending: true }) as StaffMember),
  ]
}

export async function inviteStaff(email: string, role: StaffRole): Promise<'added' | 'invited'> {
  const { data, error } = await sb().rpc('invite_staff', { p_email: email, p_role: role })
  if (error) throw new Error(error.message.includes('invalid_email') ? 'That email address doesn’t look right.' : error.message)
  return data
}

export async function removeStaff(email: string): Promise<void> {
  const { error } = await sb().rpc('remove_staff', { p_email: email })
  if (error) throw new Error(error.message.includes('cannot_remove_self') ? 'You can’t remove yourself.' : error.message)
}
