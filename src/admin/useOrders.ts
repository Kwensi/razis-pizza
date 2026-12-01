/**
 * Orders for the staff dashboard, from the back end when it is configured (shared and live) or
 * from this browser's storage in demo mode.
 */
import { useCallback, useEffect, useState } from 'react'
import { getOrder, listOrders, repriceOrder, setOrderStatus } from '../lib/orders'
import type { Catalog, Order, OrderStatus } from '../lib/types'
import { useCatalog } from '../state/catalog'
import { fetchOrder, fetchOrders, subscribeOrders, updateOrderStatus } from './staffBackend'

export function upsertOrder(all: Order[], o: Order): Order[] {
  const i = all.findIndex((x) => x.ref === o.ref)
  if (i === -1) return [o, ...all].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  const next = [...all]
  next[i] = o
  return next
}

export function useOrders() {
  const { catalog, live } = useCatalog()
  const currency = catalog.settings.currency.code
  const [orders, setOrders] = useState<Order[] | null>(null)
  const [error, setError] = useState('')

  const reload = useCallback(async () => {
    try {
      setOrders(live ? await fetchOrders(currency) : await listOrders())
      setError('')
    } catch (e) {
      setError(`Could not load orders: ${(e as Error).message}`)
      setOrders((o) => o ?? [])
    }
  }, [live, currency])

  useEffect(() => { reload() }, [reload])
  useEffect(() => {
    if (!live) return
    return subscribeOrders(currency, (o) => setOrders((all) => upsertOrder(all ?? [], o)))
  }, [live, currency])

  const replace = useCallback((o: Order) => setOrders((all) => upsertOrder(all ?? [], o)), [])
  return { orders, error, reload, replace }
}

export function useOrder(ref: string) {
  const { catalog, live } = useCatalog()
  const currency = catalog.settings.currency.code
  const [order, setOrder] = useState<Order | null | undefined>()
  const [error, setError] = useState('')
  useEffect(() => {
    let off = false
    ;(live ? fetchOrder(ref, currency) : getOrder(ref))
      .then((o) => { if (!off) setOrder(o ?? null) })
      .catch((e) => { if (!off) { setError((e as Error).message); setOrder(null) } })
    if (!live) return () => { off = true }
    const unsubscribe = subscribeOrders(currency, (o) => { if (o.ref === ref) setOrder(o) })
    return () => { off = true; unsubscribe() }
  }, [ref, live, currency])
  return { order, setOrder, error }
}

/**
 * Move an order to a new status. For online orders that haven't been checked yet, the prices are
 * recalculated from the live menu at the same time (unless the order is being cancelled or the menu
 * no longer has one of its items, in which case staff are warned on the order page).
 */
export async function changeStatus(order: Order, status: OrderStatus, catalog: Catalog, live: boolean): Promise<Order> {
  if (!live) return (await setOrderStatus(order.ref, status)) ?? order
  const reprice = !order.verified && status !== 'cancelled' ? repriceOrder(catalog, order) : null
  const usable = reprice && reprice.errors.length === 0 ? { lines: reprice.lines, totals: reprice.totals } : undefined
  return updateOrderStatus(order.ref, status, catalog.settings.currency.code, usable)
}
