import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultCatalog as cat } from '../data/catalog'
import { applyTracked, configureBackend, fetchRemoteCatalog, flushOutbox, isQueued, queueOrder, SYNC_EVENT, trackOrder, type SyncDetail } from './backend'
import { buildOrder, getOrder, repriceOrder, saveOrder } from './orders'
import type { CartLine, CustomerDetails, Order } from './types'

const URL_ = 'https://demo.supabase.co'
const customer: CustomerDetails = {
  name: 'Ama Mensah', phone: '024 123 4567', orderType: 'pickup', zoneId: '', address: '', landmark: '',
  instructions: '', paymentMethod: 'cash_pickup', promoCode: '',
}
const cart: CartLine[] = [{ lineId: 'a', productId: 'pepperoni', quantity: 2, notes: '',
  pizza: { sizeId: 'L', crustId: 'thin', addedToppings: ['mushrooms'], removedToppings: [], cheese: 'regular' } }]
let n = 0
function makeOrder(): Order {
  const ref = `RP-261201-${'ABCDEFGHJK'[n++ % 10].repeat(5)}`
  const { order } = buildOrder(cat, cart, customer, ref, new Date('2026-12-01T12:00:00Z'))
  return { ...order, cart, trackToken: '11111111-1111-1111-1111-111111111111', sync: 'pending', message: 'NEW ORDER' }
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
let fetchMock: ReturnType<typeof vi.fn>

beforeEach(() => {
  localStorage.clear()
  configureBackend({ url: URL_, key: 'publishable-key' })
  fetchMock = vi.fn()
  vi.stubGlobal('fetch', fetchMock)
})
afterEach(() => {
  vi.unstubAllGlobals()
  configureBackend(null)
})

describe('back end: customer side', () => {
  it('does nothing at all when no back end is configured', async () => {
    configureBackend(null)
    expect(await queueOrder(makeOrder())).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('reads the live menu with the public key only', async () => {
    fetchMock.mockResolvedValue(json(200, [{ data: cat, updated_at: '2026-12-01T10:00:00Z' }]))
    const remote = await fetchRemoteCatalog()
    expect(remote?.catalog.settings.name).toBe("Razi's Pizza")
    expect(remote?.updatedAt).toBe('2026-12-01T10:00:00Z')
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${URL_}/rest/v1/catalog?id=eq.1&select=data,updated_at`)
    expect(init.headers).toMatchObject({ apikey: 'publishable-key' })
    expect(init.headers.Authorization).toBeUndefined()
  })

  it('returns null when no menu has been published yet', async () => {
    fetchMock.mockResolvedValue(json(200, []))
    expect(await fetchRemoteCatalog()).toBeNull()
  })

  it('sends a new order, marks it as received and tells the page', async () => {
    const order = makeOrder()
    await saveOrder(order)
    fetchMock.mockResolvedValue(json(200, { ref: order.ref, status: 'new' }))
    const events: SyncDetail[] = []
    const listen = (e: Event) => events.push((e as CustomEvent<SyncDetail>).detail)
    window.addEventListener(SYNC_EVENT, listen)
    expect(await queueOrder(order)).toEqual([order.ref])
    window.removeEventListener(SYNC_EVENT, listen)

    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe(`${URL_}/rest/v1/rpc/place_order`)
    const body = JSON.parse(init.body)
    expect(body).toMatchObject({ p_ref: order.ref, p_token: order.trackToken, p_message: 'NEW ORDER' })
    expect(body.p_cart).toEqual(cart) // the choices staff need to re-price the order
    expect(body.p_customer.phone).toBe('233241234567')
    expect(isQueued(order.ref)).toBe(false)
    expect((await getOrder(order.ref))?.sync).toBe('sent')
    expect(events).toEqual([{ ref: order.ref, sync: 'sent' }])
  })

  it('keeps orders placed offline and sends them when the connection returns', async () => {
    const order = makeOrder()
    await saveOrder(order)
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect(await queueOrder(order)).toEqual([])
    expect(isQueued(order.ref)).toBe(true)
    expect((await getOrder(order.ref))?.sync).toBe('pending')

    fetchMock.mockResolvedValueOnce(json(200, { ref: order.ref, status: 'new' }))
    expect(await flushOutbox()).toEqual([order.ref])
    expect(isQueued(order.ref)).toBe(false)
    expect((await getOrder(order.ref))?.sync).toBe('sent')
  })

  it('retries after rate limiting but gives up on orders the server rejects', async () => {
    const busy = makeOrder()
    fetchMock.mockResolvedValueOnce(json(400, { code: 'P0001', message: 'rate_limited' }))
    await queueOrder(busy)
    expect(isQueued(busy.ref)).toBe(true)

    localStorage.clear()
    const bad = makeOrder()
    await saveOrder(bad)
    fetchMock.mockResolvedValueOnce(json(400, { code: '22023', message: 'invalid_phone' }))
    await queueOrder(bad)
    expect(isQueued(bad.ref)).toBe(false)
    expect(await getOrder(bad.ref)).toMatchObject({ sync: 'failed', syncError: 'invalid_phone' })
  })

  it('follows an order and only trusts totals the restaurant has confirmed', async () => {
    const order = makeOrder()
    const history = [{ status: 'new', at: '2026-12-01T12:00:00Z' }, { status: 'preparing', at: '2026-12-01T12:05:00Z' }]
    fetchMock.mockResolvedValueOnce(json(200, { status: 'preparing', status_history: history, verified: true, totals: { ...order.totals, total: 99900 } }))
    const t = await trackOrder(order.ref, order.trackToken!)
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ p_ref: order.ref, p_token: order.trackToken })
    const next = applyTracked(order, t!)
    expect(next).toMatchObject({ status: 'preparing', verified: true, sync: 'sent' })
    expect(next.totals.total).toBe(99900)
    expect(applyTracked(order, { ...t!, verified: false, totals: null }).totals.total).toBe(order.totals.total)
  })
})

describe('back end: re-pricing online orders', () => {
  it('spots a total that does not match the live menu and fixes it', () => {
    const order = makeOrder()
    const tampered: Order = { ...order, totals: { ...order.totals, total: 100 } }
    const check = repriceOrder(cat, tampered)!
    expect(check.changed).toBe(true)
    expect(check.errors).toEqual([])
    expect(check.totals.total).toBe(order.totals.total)
    expect(repriceOrder(cat, order)!.changed).toBe(false)
  })

  it('reports items that are no longer on the menu', () => {
    const order = makeOrder()
    const menu = { ...cat, products: cat.products.filter((p) => p.id !== 'pepperoni') }
    expect(repriceOrder(menu, order)!.errors.length).toBeGreaterThan(0)
    expect(repriceOrder(cat, { ...order, cart: undefined })).toBeNull()
  })
})

describe('back end: outbox timing', () => {
  it('sends an order queued while another send is already running', async () => {
    const first = makeOrder()
    const second = makeOrder()
    let release!: () => void
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => { release = () => r(json(200, {})) }))
    fetchMock.mockResolvedValue(json(200, {}))
    const running = queueOrder(first)          // pass 1 starts and waits on the network
    await Promise.resolve()
    const queued = queueOrder(second)           // added mid-flight
    release()
    expect(await running).toEqual([first.ref, second.ref])
    expect(await queued).toEqual([first.ref, second.ref])
    expect(isQueued(second.ref)).toBe(false)
  })
})

describe('back end: outbox after an empty pass', () => {
  it('still sends orders queued after a pass that found nothing to send', async () => {
    expect(await flushOutbox()).toEqual([]) // nothing waiting
    const order = makeOrder()
    fetchMock.mockResolvedValue(json(200, {}))
    expect(await queueOrder(order)).toEqual([order.ref])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
