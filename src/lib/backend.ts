/**
 * Customer-side connection to the Supabase back end, using plain fetch so shoppers never download
 * the Supabase library (the staff dashboard loads it separately, see src/admin/staffBackend.ts).
 *
 * The back end is ON when the site is built with VITE_SUPABASE_URL and VITE_SUPABASE_KEY.
 * Without them every function here is a no-op and the site runs in WhatsApp-only demo mode.
 */
import { getOrder, saveOrder } from './orders'
import type { CartLine, Catalog, Order, OrderStatus, OrderTotals } from './types'

export interface BackendConfig { url: string; key: string }

const env = import.meta.env as Record<string, string | undefined>
let config: BackendConfig | null =
  env.VITE_SUPABASE_URL && env.VITE_SUPABASE_KEY ? { url: env.VITE_SUPABASE_URL.replace(/\/+$/, ''), key: env.VITE_SUPABASE_KEY } : null

export const backendConfig = () => config
export const hasBackend = () => config !== null
/** Tests only. */
export function configureBackend(next: BackendConfig | null) { config = next }

export class BackendError extends Error {
  readonly code: string
  readonly permanent: boolean
  constructor(message: string, code: string, permanent: boolean) {
    super(message)
    this.code = code
    this.permanent = permanent
  }
}

/** Database errors that will never succeed on retry. */
const PERMANENT = /invalid_|payload_too_large|ref_taken/

async function request<T>(path: string, init: RequestInit = {}, timeoutMs = 10_000): Promise<T> {
  if (!config) throw new BackendError('Back end not configured', 'not_configured', true)
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), timeoutMs)
  let res: Response
  let text: string
  try {
    res = await fetch(`${config.url}${path}`, {
      ...init,
      signal: ctrl.signal,
      headers: { apikey: config.key, 'Content-Type': 'application/json', Accept: 'application/json', ...init.headers },
    })
    text = await res.text()
  } catch {
    throw new BackendError('Could not reach the server', 'network', false)
  } finally {
    clearTimeout(timer)
  }
  let body: { message?: string } | null = null
  try { body = text ? JSON.parse(text) : null } catch { /* non-JSON error page */ }
  if (!res.ok) {
    const message = String(body?.message ?? `HTTP ${res.status}`)
    const code = /^[a-z_]+$/.test(message) ? message : String(res.status)
    throw new BackendError(message, code, PERMANENT.test(message))
  }
  return body as T
}

const rpc = <T>(name: string, args: Record<string, unknown>) => request<T>(`/rest/v1/rpc/${name}`, { method: 'POST', body: JSON.stringify(args) })

// ---------- menu ----------

export interface RemoteCatalog { catalog: Catalog; updatedAt: string }

/** The live menu, or null when none has been published yet. Throws when offline. */
export async function fetchRemoteCatalog(): Promise<RemoteCatalog | null> {
  const rows = await request<{ data: Catalog; updated_at: string }[]>('/rest/v1/catalog?id=eq.1&select=data,updated_at', {}, 6000)
  return rows?.[0] ? { catalog: rows[0].data, updatedAt: rows[0].updated_at } : null
}

// ---------- placing orders (with an offline-safe outbox) ----------

export interface PendingOrder {
  ref: string
  token: string
  customer: Order['customer']
  cart: CartLine[]
  lines: Order['lines']
  totals: OrderTotals
  message: string
  createdAt: string
}

const OUTBOX_KEY = 'pz.outbox.v1'
export const SYNC_EVENT = 'pz:order-sync'
export type SyncDetail = { ref: string; sync: NonNullable<Order['sync']>; error?: string }

function readOutbox(): PendingOrder[] {
  try { return JSON.parse(localStorage.getItem(OUTBOX_KEY) ?? '[]') } catch { return [] }
}
function writeOutbox(items: PendingOrder[]) {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(items)) } catch { /* private mode */ }
}

/** Order fields the back end needs, from a freshly built order. */
export function toPending(order: Order): PendingOrder {
  return {
    ref: order.ref, token: order.trackToken ?? '', customer: order.customer, cart: order.cart ?? [], lines: order.lines,
    totals: order.totals, message: order.message, createdAt: order.createdAt,
  }
}

async function markLocal(ref: string, patch: Partial<Order>) {
  try {
    const o = await getOrder(ref)
    if (o) await saveOrder({ ...o, ...patch })
  } catch { /* IndexedDB unavailable */ }
}

function announce(detail: SyncDetail) {
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent<SyncDetail>(SYNC_EVENT, { detail }))
}

/** Save the order for sending and try straight away. Never throws. */
export function queueOrder(order: Order): Promise<string[]> {
  if (!config) return Promise.resolve([])
  writeOutbox([...readOutbox().filter((p) => p.ref !== order.ref), toPending(order)])
  return flushOutbox()
}

let flushing: Promise<string[]> | null = null
let flushAgain = false

async function sendOutbox(sent: string[]) {
  for (const p of readOutbox()) {
    try {
      await rpc('place_order', {
        p_ref: p.ref, p_token: p.token, p_customer: p.customer, p_cart: p.cart, p_lines: p.lines,
        p_totals: p.totals, p_message: p.message, p_client_created_at: p.createdAt,
      })
      sent.push(p.ref)
      writeOutbox(readOutbox().filter((x) => x.ref !== p.ref))
      await markLocal(p.ref, { sync: 'sent', syncError: undefined })
      announce({ ref: p.ref, sync: 'sent' })
    } catch (err) {
      const e = err instanceof BackendError ? err : new BackendError(String(err), 'unknown', false)
      if (e.permanent) {
        writeOutbox(readOutbox().filter((x) => x.ref !== p.ref))
        await markLocal(p.ref, { sync: 'failed', syncError: e.code })
        announce({ ref: p.ref, sync: 'failed', error: e.code })
      } else {
        announce({ ref: p.ref, sync: 'pending', error: e.code })
        if (e.code === 'network') return // offline: try the rest later
      }
    }
  }
}

/** Send every waiting order. Returns the refs that reached the restaurant. Safe to call often. */
export function flushOutbox(): Promise<string[]> {
  if (!config) return Promise.resolve([])
  if (flushing) {
    // An order may have been queued after the running pass read the outbox: go round once more.
    flushAgain = true
    return flushing
  }
  flushAgain = false
  const run = (async () => {
    const sent: string[] = []
    do {
      flushAgain = false
      await sendOutbox(sent)
    } while (flushAgain)
    return sent
  })()
  flushing = run.finally(() => {
    flushing = null
    if (flushAgain) void flushOutbox()
  })
  return flushing
}

export const isQueued = (ref: string) => readOutbox().some((p) => p.ref === ref)

// ---------- following an order ----------

export interface TrackedStatus {
  status: OrderStatus
  status_history: { status: OrderStatus; at: string }[]
  verified: boolean
  totals: OrderTotals | null
}

/** Latest status for the customer's own order, or null if the server doesn't know it (yet). */
export async function trackOrder(ref: string, token: string): Promise<TrackedStatus | null> {
  return rpc<TrackedStatus | null>('order_status', { p_ref: ref, p_token: token })
}

/** Copy the server's status (and confirmed prices) onto the copy saved on this phone. */
export function applyTracked(order: Order, t: TrackedStatus): Order {
  return {
    ...order,
    status: t.status,
    statusHistory: t.status_history,
    verified: t.verified,
    totals: t.verified && t.totals ? t.totals : order.totals,
    sync: 'sent',
  }
}

export const FINAL_STATUSES: OrderStatus[] = ['completed', 'cancelled']
