import { AlertTriangle, Check, CheckCircle2, ClipboardList, Copy, Hourglass, Loader2, MessageCircle, Phone, XCircle } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Link, useLocation, useParams } from 'react-router-dom'
import { useDocumentTitle, useMoney } from '../components/ui'
import { applyTracked, FINAL_STATUSES, flushOutbox, hasBackend, SYNC_EVENT, trackOrder, type SyncDetail } from '../lib/backend'
import { getOrder, listOrders, saveOrder, statusLabel } from '../lib/orders'
import type { Order, OrderStatus } from '../lib/types'
import { whatsappUrl } from '../lib/whatsapp'
import { useCatalog } from '../state/catalog'

const POLL_MS = 20_000

/** Keeps a customer's order up to date with the restaurant while the page is open (back end only). */
export function useLiveOrder(order: Order | null | undefined, setOrder: (o: Order) => void) {
  const latest = useRef(order)
  useEffect(() => { latest.current = order }, [order])
  const ref = order?.ref
  const token = order?.trackToken
  const done = !!order && FINAL_STATUSES.includes(order.status)
  useEffect(() => {
    if (!hasBackend() || !ref || !token || done) return
    let stopped = false
    const tick = async () => {
      if (document.visibilityState === 'hidden') return
      try {
        if (latest.current?.sync !== 'sent') await flushOutbox()
        const t = await trackOrder(ref, token)
        const cur = latest.current
        if (stopped || !t || !cur) return
        const next = applyTracked(cur, t)
        setOrder(next)
        saveOrder(next).catch(() => {})
      } catch { /* offline: try again on the next tick */ }
    }
    const onSync = (e: Event) => {
      const d = (e as CustomEvent<SyncDetail>).detail
      const cur = latest.current
      if (cur && d.ref === ref) setOrder({ ...cur, sync: d.sync, syncError: d.error })
    }
    tick()
    const id = setInterval(tick, POLL_MS)
    window.addEventListener(SYNC_EVENT, onSync)
    document.addEventListener('visibilitychange', tick)
    return () => {
      stopped = true
      clearInterval(id)
      window.removeEventListener(SYNC_EVENT, onSync)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [ref, token, done, setOrder])
}

const STEPS: Record<'pickup' | 'delivery', { id: OrderStatus; label: string }[]> = {
  pickup: [
    { id: 'new', label: 'Received' }, { id: 'accepted', label: 'Confirmed' }, { id: 'preparing', label: 'In the oven' },
    { id: 'ready', label: 'Ready to collect' }, { id: 'completed', label: 'Collected' },
  ],
  delivery: [
    { id: 'new', label: 'Received' }, { id: 'accepted', label: 'Confirmed' }, { id: 'preparing', label: 'In the oven' },
    { id: 'out_for_delivery', label: 'On the way' }, { id: 'completed', label: 'Delivered' },
  ],
}

/** Live progress for back-end orders. */
export function OrderTracker({ order }: { order: Order }) {
  if (!hasBackend() || !order.trackToken) return null
  if (order.sync === 'failed') {
    return (
      <div role="alert" className="rounded-2xl bg-brand-soft p-4 text-sm text-brand-dark">
        <p className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> We couldn’t send this order to the kitchen online</p>
        <p className="mt-1">Please make sure you send the WhatsApp message, or call us.</p>
      </div>
    )
  }
  if (order.sync !== 'sent') {
    return (
      <p role="status" className="flex items-center gap-2 rounded-2xl bg-cream p-4 text-sm font-semibold">
        <Loader2 size={18} className="shrink-0 animate-spin" />
        {typeof navigator !== 'undefined' && !navigator.onLine ? 'You’re offline. Your order will reach the kitchen as soon as you’re back online.' : 'Sending your order to the kitchen…'}
      </p>
    )
  }
  if (order.status === 'cancelled') {
    return <p role="status" className="flex items-center gap-2 rounded-2xl bg-brand-soft p-4 text-sm font-bold text-brand-dark"><XCircle size={18} /> This order was cancelled. Call us if you have questions.</p>
  }
  const steps = STEPS[order.customer.orderType]
  const current = Math.max(0, steps.findIndex((s) => s.id === order.status))
  const at = (id: OrderStatus) => order.statusHistory.findLast((h) => h.status === id)?.at
  return (
    <section aria-label="Order progress" className="rounded-2xl border border-ink/10 p-5">
      <p className="flex items-center gap-2 text-sm font-bold text-basil"><CheckCircle2 size={18} /> The kitchen has your order · updates live</p>
      <ol className="mt-4">
        {steps.map((s, i) => {
          const reached = i <= current
          const time = at(s.id)
          return (
            <li key={s.id} aria-current={i === current ? 'step' : undefined} className="relative flex items-center gap-3 pb-4 last:pb-0">
              {i < steps.length - 1 && <span aria-hidden className={`absolute left-[11px] top-6 h-[calc(100%-16px)] w-0.5 ${i < current ? 'bg-brand' : 'bg-ink/10'}`} />}
              <span aria-hidden className={`relative grid h-6 w-6 shrink-0 place-items-center rounded-full border-2 ${reached ? 'border-brand bg-brand text-white' : 'border-ink/15 bg-white'}`}>
                {reached && <Check size={14} strokeWidth={3} />}
              </span>
              <span className={`flex-1 text-sm ${i === current ? 'font-extrabold' : reached ? 'font-semibold' : 'text-ink-soft'}`}>{s.label}</span>
              {reached && time && <span className="text-xs tabular-nums text-ink-soft">{new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

export function OrderPlaced() {
  const { ref = '' } = useParams()
  const { state } = useLocation() as { state?: { order?: Order; launched?: boolean } }
  const { catalog } = useCatalog()
  const money = useMoney()
  const s = catalog.settings
  const [order, setOrder] = useState<Order | null | undefined>(state?.order?.ref === ref ? state.order : undefined)
  const [copied, setCopied] = useState(false)
  useDocumentTitle(`Order ${ref}`)

  useEffect(() => {
    if (order) return
    getOrder(ref).then((o) => setOrder(o ?? null)).catch(() => setOrder(null))
  }, [ref, order])
  useLiveOrder(order, setOrder)

  if (order === undefined) return <p className="container-page py-24 text-center text-ink-soft">Loading your order…</p>
  if (order === null) {
    return (
      <div className="container-page py-24 text-center">
        <h1 className="text-3xl font-extrabold">Order not found on this device</h1>
        <p className="mt-2 text-ink-soft">Order details are stored in the browser where the order was placed.</p>
        <Link to="/menu" className="btn-primary mt-6">Back to menu</Link>
      </div>
    )
  }

  const url = whatsappUrl(s.whatsappNumber, order.message)
  const launchedFailed = state?.launched === false
  const copy = async () => {
    try { await navigator.clipboard.writeText(order.message); setCopied(true) } catch { setCopied(false) }
  }
  const pay = order.customer.paymentMethod

  return (
    <div className="container-page max-w-3xl py-10">
      <div className="card overflow-hidden">
        <div className="bg-ink p-7 text-white sm:p-9">
          <p className="inline-flex items-center gap-2 rounded-full bg-gold px-3 py-1 text-xs font-bold text-ink">
            <Hourglass size={14} /> {order.status === 'new' ? 'Sent · awaiting restaurant confirmation' : statusLabel(order.status)}
          </p>
          <h1 className="mt-4 text-3xl font-extrabold sm:text-4xl">Thanks, {order.customer.name.split(' ')[0]}!</h1>
          <p className="mt-2 text-white/80">Your order reference is</p>
          <p className="mt-1 font-mono text-2xl font-bold tracking-wider" data-testid="order-ref">{order.ref}</p>
        </div>

        <div className="space-y-6 p-7 sm:p-9">
          <OrderTracker order={order} />
          {launchedFailed ? (
            <div role="alert" className="rounded-2xl bg-brand-soft p-4 text-sm text-brand-dark">
              <p className="flex items-center gap-2 font-bold"><AlertTriangle size={18} /> WhatsApp didn’t open automatically</p>
              <p className="mt-1">Tap “Send on WhatsApp” below. If you don’t have WhatsApp, copy the order and send it by SMS, or call us.</p>
            </div>
          ) : (
            <div className="rounded-2xl bg-cream p-4 text-sm">
              <p className="font-bold">Important: press “Send” in WhatsApp.</p>
              <p className="mt-1 text-ink-soft">
                {order.sync === 'sent'
                  ? <>The WhatsApp message lets {s.name} chat with you about your order and confirm the final total.</>
                  : <>Your order is <strong>not confirmed yet</strong>. {s.name} will reply on WhatsApp to confirm they received it, that everything is available, and the final total.</>}
              </p>
            </div>
          )}

          <div className="grid gap-2 sm:grid-cols-3">
            <a href={url} target="_blank" rel="noopener noreferrer" className="btn-whatsapp"><MessageCircle size={18} /> Send on WhatsApp</a>
            <button type="button" onClick={copy} className="btn-ghost">{copied ? <Check size={18} /> : <Copy size={18} />}{copied ? 'Copied' : 'Copy order'}</button>
            <a href={`tel:${s.phone.replace(/\s/g, '')}`} className="btn-ghost"><Phone size={18} /> Call us</a>
          </div>

          {(pay === 'momo' || pay === 'bank') && (
            <section className="rounded-2xl border border-ink/10 p-5 text-sm">
              <h2 className="font-sans text-base font-bold">{s.payments[pay].label} details</h2>
              {pay === 'momo' ? (
                <ul className="mt-2 space-y-1">{s.payments.momo.accounts.map((a) => <li key={a.number}><strong>{a.network}:</strong> {a.number} · {a.accountName}</li>)}</ul>
              ) : (
                <p className="mt-2">{s.payments.bank.bankName} · {s.payments.bank.accountName} · <strong>{s.payments.bank.accountNumber}</strong> · {s.payments.bank.branch}</p>
              )}
              <p className="mt-2">Amount: <strong>{money(order.totals.total)}</strong> · Reference: <strong>{order.ref}</strong></p>
              <p className="mt-2 text-ink-soft">{s.payments[pay].instructions} Payment is only confirmed when the restaurant verifies it.</p>
            </section>
          )}

          <section>
            <h2 className="font-sans text-base font-bold">{order.customer.orderType === 'delivery' ? 'Delivery to' : 'Pickup from'}</h2>
            <p className="mt-1 text-sm text-ink-soft">
              {order.customer.orderType === 'delivery'
                ? `${order.customer.address}${order.customer.landmark ? ` · Landmark: ${order.customer.landmark}` : ''} · ${s.deliveryZones.find((z) => z.id === order.customer.zoneId)?.name ?? ''}`
                : `${s.address}, ${s.city} · ready about ${s.pickupPrepMinutes} min after confirmation`}
            </p>
          </section>

          <section>
            <h2 className="font-sans text-base font-bold">Items</h2>
            <ul className="mt-2 divide-y divide-ink/5 text-sm">
              {order.lines.map((l, i) => (
                <li key={i} className="py-2.5">
                  <p className="flex justify-between gap-3 font-semibold"><span>{l.quantity} × {l.name}</span><span className="tabular-nums">{money(l.lineTotal)}</span></p>
                  {l.details.length > 0 && <p className="text-ink-soft">{l.details.join(' · ')}</p>}
                </li>
              ))}
            </ul>
            <dl className="mt-3 space-y-1 border-t border-ink/10 pt-3 text-sm">
              <div className="flex justify-between"><dt>Subtotal</dt><dd>{money(order.totals.subtotal)}</dd></div>
              {order.totals.discount > 0 && <div className="flex justify-between text-basil"><dt>Discount · {order.totals.promotionName}</dt><dd>−{money(order.totals.discount)}</dd></div>}
              {order.customer.orderType === 'delivery' && <div className="flex justify-between"><dt>Delivery</dt><dd>{order.totals.delivery ? money(order.totals.delivery) : 'FREE'}</dd></div>}
              <div className="flex justify-between text-lg font-bold"><dt>Total</dt><dd>{money(order.totals.total)}</dd></div>
            </dl>
          </section>
          <Link to="/menu" className="inline-flex font-bold text-brand">Order something else →</Link>
        </div>
      </div>
    </div>
  )
}

export function MyOrders() {
  const money = useMoney()
  const [orders, setOrders] = useState<Order[] | null>(null)
  useDocumentTitle('My orders')
  useEffect(() => {
    let off = false
    listOrders().then(async (all) => {
      const mine = all.filter((o) => o.source === 'this-device')
      if (!off) setOrders(mine)
      if (!hasBackend()) return
      await flushOutbox().catch(() => [])
      // Refresh the status of recent orders that are still in progress.
      const fresh = await Promise.all(mine.map(async (o) => {
        if (!o.trackToken || FINAL_STATUSES.includes(o.status) || Date.now() - Date.parse(o.createdAt) > 3 * 86_400_000) return o
        try {
          const t = await trackOrder(o.ref, o.trackToken)
          if (!t) return o
          const next = applyTracked(o, t)
          await saveOrder(next).catch(() => {})
          return next
        } catch { return o }
      }))
      if (!off) setOrders(fresh)
    }).catch(() => { if (!off) setOrders([]) })
    return () => { off = true }
  }, [])
  return (
    <div className="container-page max-w-3xl py-10">
      <h1 className="text-4xl font-extrabold">My orders</h1>
      <p className="mt-2 text-ink-soft">Orders sent from this device. {hasBackend() ? 'Tap an order to follow it live.' : 'Order status updates come from the restaurant on WhatsApp.'}</p>
      {orders === null ? <p className="py-10 text-ink-soft">Loading…</p> : orders.length === 0 ? (
        <div className="py-16 text-center">
          <ClipboardList className="mx-auto text-brand" size={36} />
          <p className="mt-3 text-ink-soft">No orders yet.</p>
          <Link to="/menu" className="btn-primary mt-6">Start an order</Link>
        </div>
      ) : (
        <ul className="mt-6 space-y-3">
          {orders.map((o) => (
            <li key={o.ref}>
              <Link to={`/order/${o.ref}`} className="card flex items-center justify-between gap-4 p-5 hover:shadow-lg">
                <span>
                  <span className="block font-mono font-bold">{o.ref}</span>
                  <span className="text-sm text-ink-soft">{new Date(o.createdAt).toLocaleString()} · {o.lines.reduce((s, l) => s + l.quantity, 0)} items</span>
                </span>
                <span className="text-right">
                  <span className="block font-bold tabular-nums">{money(o.totals.total)}</span>
                  {hasBackend() && o.trackToken && <span className="text-xs font-semibold text-ink-soft">{o.sync === 'sent' ? statusLabel(o.status) : o.sync === 'failed' ? 'Not sent online' : 'Sending…'}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
