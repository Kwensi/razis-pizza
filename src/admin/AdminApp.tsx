/* eslint-disable react-refresh/only-export-components */
import { BarChart3, BellRing, CheckCircle2, ClipboardList, Info, Loader2, LogOut, Pizza, Settings, Tag, Store, Users } from 'lucide-react'
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, NavLink, Route, Routes } from 'react-router-dom'
import { useDocumentTitle, useMoney } from '../components/ui'
import { clearOrders, makeSampleOrders, orderStats, saveOrder, statusLabel } from '../lib/orders'
import { formatMoney } from '../lib/pricing'
import type { Order } from '../lib/types'
import { useCatalog } from '../state/catalog'
import MenuAdmin from './MenuAdmin'
import { ImportOrder, OrderDetail, OrdersList } from './OrdersAdmin'
import { PromotionsAdmin, SettingsAdmin } from './SettingsAdmin'
import StaffAdmin from './StaffAdmin'
import {
  claimOwner, currentSession, myRole, onSessionChange, publishCatalog, signIn, signOut, signUp, subscribeOrders, type StaffRole,
} from './staffBackend'
import { useOrders } from './useOrders'

const SESSION_KEY = 'pz.admin.session'

export async function sha256(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function PinGate({ onUnlock }: { onUnlock: () => void }) {
  const { catalog } = useCatalog()
  const [pin, setPin] = useState('')
  const [error, setError] = useState('')
  const [attempts, setAttempts] = useState(0)
  useDocumentTitle('Staff login')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (attempts >= 5) { setError('Too many attempts. Reload the page to try again.'); return }
    if ((await sha256(pin)) === catalog.settings.adminPinHash) {
      sessionStorage.setItem(SESSION_KEY, catalog.settings.adminPinHash)
      onUnlock()
    } else {
      setAttempts((a) => a + 1)
      setError('Incorrect PIN.')
      setPin('')
    }
  }
  return (
    <div className="grid min-h-dvh place-items-center bg-ink p-4">
      <form onSubmit={submit} className="card w-full max-w-sm p-7">
        <img src="razis-logo.webp" alt="" className="h-16 w-auto" />
        <h1 className="mt-4 text-2xl font-extrabold">Staff dashboard</h1>
        <p className="mt-1 text-sm text-ink-soft">Enter the admin PIN. Default demo PIN: <strong>1234</strong> — change it in Settings.</p>
        <label htmlFor="pin" className="label mt-5">PIN</label>
        <input id="pin" type="password" inputMode="numeric" autoComplete="current-password" className="field text-center text-2xl tracking-[0.5em]"
          value={pin} onChange={(e) => setPin(e.target.value)} maxLength={12} autoFocus />
        {error && <p role="alert" className="mt-2 text-sm font-medium text-brand">{error}</p>}
        <button type="submit" className="btn-primary mt-5 w-full">Unlock</button>
        <Link to="/" className="mt-4 block text-center text-sm font-semibold text-ink-soft">← Back to the shop</Link>
      </form>
    </div>
  )
}

export function DemoModeNotice() {
  const { live, publishError } = useCatalog()
  if (live) {
    return (
      <div className="no-print space-y-2">
        {publishError && <p role="alert" className="rounded-2xl bg-brand-soft p-4 text-sm font-semibold text-brand-dark">{publishError}</p>}
        <p className="flex items-center gap-2 rounded-2xl border border-basil/30 bg-[#eef5e8] p-4 text-sm font-semibold text-basil">
          <CheckCircle2 size={18} className="shrink-0" /> Live: orders, menu and prices are shared by every staff device and customers see changes straight away.
        </p>
      </div>
    )
  }
  return (
    <details className="no-print rounded-2xl border border-gold/40 bg-[#fdf3e3] p-4 text-sm">
      <summary className="flex cursor-pointer items-center gap-2 font-bold text-[#7a4a0c]"><Info size={18} /> Demo mode: data is stored in this browser only</summary>
      <div className="mt-3 space-y-2 leading-relaxed text-ink">
        <p>This dashboard runs entirely in the browser with no server. That means:</p>
        <ul className="list-disc space-y-1 pl-5">
          <li><strong>Orders</strong> are those placed on this device, or added by tapping the staff link inside a WhatsApp order message (Orders → Import). Customer phones do not sync to this dashboard.</li>
          <li><strong>Menu, price and settings edits</strong> apply to this browser only until you <em>publish</em> them (Settings → Publish) by uploading <code>catalog.json</code> to the website.</li>
          <li>The <strong>PIN</strong> only keeps casual visitors out. It is not secure authentication: anyone with technical skills can read browser data.</li>
        </ul>
        <p>For shared, multi-device, secure administration use the free-tier Supabase setup described in <code>docs/PRODUCTION.md</code>.</p>
      </div>
    </details>
  )
}

function Dashboard() {
  const money = useMoney()
  const { catalog, live } = useCatalog()
  const { orders: loaded, error, reload: load } = useOrders()
  const orders = loaded ?? []
  useDocumentTitle('Dashboard')
  const stats = orderStats(orders, new Date())
  const max = Math.max(1, ...stats.last7Days.map((d) => d.total))
  const hasSamples = orders.some((o) => o.source === 'sample')

  const tiles = [
    { label: 'Total orders', value: String(stats.totalOrders) },
    { label: 'Sales today', value: money(stats.today) },
    { label: 'Last 7 days', value: money(stats.week) },
    { label: 'This month', value: money(stats.month) },
    { label: 'Average order', value: money(stats.averageOrder) },
  ]

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h1 className="text-3xl font-extrabold">Dashboard</h1>
        <div className="flex gap-2">
          {live ? null : hasSamples ? (
            <button type="button" className="btn-ghost py-2 text-sm" onClick={async () => {
              const keep = orders.filter((x) => x.source !== 'sample')
              await clearOrders(); for (const o of keep) await saveOrder(o); load()
            }}>Remove sample orders</button>
          ) : (
            <button type="button" className="btn-ghost py-2 text-sm" onClick={async () => {
              for (const o of makeSampleOrders(catalog, new Date())) await saveOrder(o)
              load()
            }}>Load sample orders</button>
          )}
        </div>
      </div>
      <DemoModeNotice />
      {error && <p role="alert" className="rounded-2xl bg-brand-soft p-4 text-sm text-brand-dark">{error}</p>}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        {tiles.map((t) => (
          <div key={t.label} className="card p-5">
            <p className="text-xs font-bold uppercase tracking-wider text-ink-soft">{t.label}</p>
            <p className="mt-2 text-2xl font-bold tabular-nums">{t.value}</p>
          </div>
        ))}
      </div>
      <div className="grid gap-6 lg:grid-cols-[1.4fr_1fr]">
        <section className="card p-6">
          <h2 className="text-xl font-extrabold">Sales, last 7 days</h2>
          <div className="mt-6 flex h-48 items-end gap-2" role="img" aria-label="Bar chart of daily sales for the last 7 days">
            {stats.last7Days.map((d, i) => (
              <div key={i} className="flex h-full flex-1 flex-col items-center justify-end gap-2">
                <span className="text-[10px] font-bold tabular-nums text-ink-soft">{d.total ? money(d.total) : ''}</span>
                <div className="w-full rounded-t-lg bg-brand" style={{ height: `${(d.total / max) * 100}%`, minHeight: d.total ? 4 : 0 }} />
                <span className="text-xs font-semibold">{d.label}</span>
              </div>
            ))}
          </div>
        </section>
        <section className="card p-6">
          <h2 className="text-xl font-extrabold">Best sellers</h2>
          {stats.bestSellers.length === 0 ? <p className="mt-4 text-sm text-ink-soft">No orders yet.</p> : (
            <ol className="mt-4 space-y-3">
              {stats.bestSellers.map((b, i) => (
                <li key={b.name} className="flex items-center gap-3 text-sm">
                  <span className="grid h-7 w-7 place-items-center rounded-full bg-cream font-bold">{i + 1}</span>
                  <span className="flex-1 font-semibold">{b.name}</span>
                  <span className="text-ink-soft">{b.quantity} sold</span>
                  <span className="w-20 text-right font-bold tabular-nums">{money(b.revenue)}</span>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
      <section className="card p-6">
        <div className="flex items-center justify-between"><h2 className="text-xl font-extrabold">Latest orders</h2><Link to="orders" className="text-sm font-bold text-brand">All orders →</Link></div>
        <ul className="mt-3 divide-y divide-ink/5 text-sm">
          {orders.slice(0, 6).map((o) => (
            <li key={o.ref}><Link to={`orders/${o.ref}`} className="flex items-center justify-between gap-3 py-3 hover:text-brand">
              <span className="font-mono font-bold">{o.ref}</span><span className="hidden flex-1 sm:block">{o.customer.name}</span>
              <span className="rounded-full bg-cream px-2.5 py-1 text-xs font-bold">{statusLabel(o.status)}</span>
              <span className="w-20 text-right font-bold tabular-nums">{money(o.totals.total)}</span>
            </Link></li>
          ))}
          {loaded === null && <li className="py-4 text-ink-soft">Loading…</li>}
          {loaded !== null && orders.length === 0 && <li className="py-4 text-ink-soft">No orders yet. Place a test order from the shop{live ? '' : ', or load sample orders'}.</li>}
        </ul>
      </section>
    </div>
  )
}

// ---------- staff sign-in (back end) ----------

interface StaffInfo { role: StaffRole | 'demo'; email: string; signOut: () => void }
const StaffContext = createContext<StaffInfo>({ role: 'demo', email: '', signOut: () => {} })
export const useStaff = () => useContext(StaffContext)

function AuthCard({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-dvh place-items-center bg-ink p-4">
      <div className="card w-full max-w-sm p-7">
        <img src="razis-logo.webp" alt="" className="h-16 w-auto" />
        {children}
        <Link to="/" className="mt-4 block text-center text-sm font-semibold text-ink-soft">← Back to the shop</Link>
      </div>
    </div>
  )
}

function StaffSignIn() {
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  useDocumentTitle('Staff login')
  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(''); setNotice(''); setBusy(true)
    try {
      if (mode === 'in') await signIn(email, password)
      else if (await signUp(email, password)) {
        setNotice('Account created. Open the confirmation email we just sent you, tap the link, then come back and sign in.')
        setMode('in')
      }
    } catch (err) { setError((err as Error).message) } finally { setBusy(false) }
  }
  return (
    <AuthCard>
      <form onSubmit={submit}>
        <h1 className="mt-4 text-2xl font-extrabold">{mode === 'in' ? 'Staff sign in' : 'Create staff account'}</h1>
        <p className="mt-1 text-sm text-ink-soft">{mode === 'in' ? 'Use the email and password for your staff account.' : 'After creating it, ask the owner to add your email on the Staff page.'}</p>
        <label htmlFor="email" className="label mt-5">Email</label>
        <input id="email" type="email" autoComplete="email" required className="field" value={email} onChange={(e) => setEmail(e.target.value)} />
        <label htmlFor="password" className="label mt-4">Password</label>
        <input id="password" type="password" required minLength={mode === 'up' ? 8 : undefined} autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
          className="field" value={password} onChange={(e) => setPassword(e.target.value)} />
        {error && <p role="alert" className="mt-3 text-sm font-medium text-brand">{error}</p>}
        {notice && <p role="status" className="mt-3 rounded-xl bg-cream p-3 text-sm">{notice}</p>}
        <button type="submit" disabled={busy} className="btn-primary mt-5 w-full">
          {busy && <Loader2 size={18} className="animate-spin" />}{mode === 'in' ? 'Sign in' : 'Create account'}
        </button>
        <button type="button" className="mt-3 w-full text-sm font-semibold text-brand" onClick={() => { setMode(mode === 'in' ? 'up' : 'in'); setError('') }}>
          {mode === 'in' ? 'New staff member? Create an account' : 'Already have an account? Sign in'}
        </button>
      </form>
    </AuthCard>
  )
}

/** Signed in, but not (yet) staff: either set up the first owner or explain what to do. */
function NoAccess({ email, unclaimed, onClaimed }: { email: string; unclaimed: boolean; onClaimed: () => void }) {
  const { catalog, source } = useCatalog()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  return (
    <AuthCard>
      {unclaimed ? (
        <>
          <h1 className="mt-4 text-2xl font-extrabold">Set up {catalog.settings.name}</h1>
          <p className="mt-2 text-sm text-ink-soft">No staff accounts exist yet. Make <strong>{email}</strong> the owner? The owner can add other staff later.</p>
          {error && <p role="alert" className="mt-3 text-sm font-medium text-brand">{error}</p>}
          <button type="button" disabled={busy} className="btn-primary mt-5 w-full" onClick={async () => {
            setBusy(true); setError('')
            try {
              await claimOwner()
              // First run: put the current menu online so customers and the database agree.
              if (source !== 'live') await publishCatalog(catalog, null)
              onClaimed()
            } catch (err) { setError((err as Error).message); setBusy(false) }
          }}>{busy && <Loader2 size={18} className="animate-spin" />}Yes, I’m the owner</button>
        </>
      ) : (
        <>
          <h1 className="mt-4 text-2xl font-extrabold">Waiting for access</h1>
          <p className="mt-2 text-sm text-ink-soft">You’re signed in as <strong>{email}</strong>, but this account isn’t on the staff list. Ask the owner to add this email on the Staff page, then reload.</p>
          <button type="button" className="btn-primary mt-5 w-full" onClick={() => location.reload()}>Reload</button>
        </>
      )}
      <button type="button" className="mt-3 w-full text-sm font-semibold text-ink-soft" onClick={() => signOut()}>Sign out</button>
    </AuthCard>
  )
}

function LiveStaffGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<{ step: 'loading' | 'signed-out' | 'no-access' | 'unclaimed' | 'ok'; email: string; role?: StaffRole; error?: string }>({ step: 'loading', email: '' })
  const [nonce, setNonce] = useState(0)
  useEffect(() => {
    let off = false
    const resolve = async () => {
      try {
        const session = await currentSession()
        if (!session) { if (!off) setState({ step: 'signed-out', email: '' }); return }
        const email = session.user.email ?? ''
        const role = await myRole()
        if (off) return
        if (role === 'owner' || role === 'staff') setState({ step: 'ok', email, role })
        else setState({ step: role === 'unclaimed' ? 'unclaimed' : 'no-access', email })
      } catch (err) {
        if (!off) setState({ step: 'signed-out', email: '', error: (err as Error).message })
      }
    }
    resolve()
    const unsubscribe = onSessionChange(() => { resolve() })
    return () => { off = true; unsubscribe() }
  }, [nonce])

  if (state.step === 'loading') return <p className="grid min-h-dvh place-items-center text-ink-soft">Checking your account…</p>
  if (state.step === 'signed-out') return <StaffSignIn />
  if (state.step !== 'ok') return <NoAccess email={state.email} unclaimed={state.step === 'unclaimed'} onClaimed={() => setNonce((n) => n + 1)} />
  return <StaffContext.Provider value={{ role: state.role!, email: state.email, signOut: () => { signOut() } }}>{children}</StaffContext.Provider>
}

function DemoGate({ children }: { children: ReactNode }) {
  const { catalog } = useCatalog()
  const [unlocked, setUnlocked] = useState(() => sessionStorage.getItem(SESSION_KEY) === catalog.settings.adminPinHash)
  useEffect(() => { setUnlocked(sessionStorage.getItem(SESSION_KEY) === catalog.settings.adminPinHash) }, [catalog.settings.adminPinHash])
  if (!unlocked) return <PinGate onUnlock={() => setUnlocked(true)} />
  return <StaffContext.Provider value={{ role: 'demo', email: '', signOut: () => { sessionStorage.removeItem(SESSION_KEY); setUnlocked(false) } }}>{children}</StaffContext.Provider>
}

// ---------- new-order alerts (back end) ----------

function beep() {
  try {
    const ctx = new AudioContext()
    ;[0, 0.25, 0.5].forEach((t) => {
      const osc = ctx.createOscillator(); const gain = ctx.createGain()
      osc.frequency.value = 880; osc.connect(gain); gain.connect(ctx.destination)
      gain.gain.setValueAtTime(0.25, ctx.currentTime + t); gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + t + 0.2)
      osc.start(ctx.currentTime + t); osc.stop(ctx.currentTime + t + 0.2)
    })
  } catch { /* audio unavailable */ }
}

function NewOrderAlerts() {
  const { catalog } = useCatalog()
  const [fresh, setFresh] = useState<Order[]>([])
  const title = useRef(document.title)
  const currency = catalog.settings.currency
  useEffect(() => subscribeOrders(currency.code, (o, change) => {
    if (change !== 'INSERT') return
    setFresh((f) => [o, ...f.filter((x) => x.ref !== o.ref)].slice(0, 3))
    beep()
    try { navigator.vibrate?.([200, 100, 200]) } catch { /* not supported */ }
    if ('Notification' in window && Notification.permission === 'granted') {
      try { new Notification(`New order ${o.ref}`, { body: `${o.customer.name} · ${formatMoney(o.totals.total, currency)}`, tag: o.ref }) } catch { /* not supported */ }
    }
  }), [currency])
  useEffect(() => {
    const base = title.current
    document.title = fresh.length ? `(${fresh.length}) New order · ${base}` : base
  }, [fresh.length])
  if (!fresh.length) return null
  return (
    <div className="no-print fixed inset-x-3 top-3 z-50 mx-auto max-w-md space-y-2" role="status" aria-live="assertive">
      {fresh.map((o) => (
        <div key={o.ref} className="animate-fade flex items-center gap-3 rounded-2xl bg-brand p-4 text-white shadow-2xl">
          <BellRing size={22} className="shrink-0" />
          <Link to={`/admin/orders/${o.ref}`} className="min-w-0 flex-1" onClick={() => setFresh((f) => f.filter((x) => x.ref !== o.ref))}>
            <p className="font-bold">New order {o.ref}</p>
            <p className="truncate text-sm text-white/85">{o.customer.name} · {o.customer.orderType} · {formatMoney(o.totals.total, currency)}</p>
          </Link>
          <button type="button" aria-label="Dismiss" className="px-2 text-xl leading-none" onClick={() => setFresh((f) => f.filter((x) => x.ref !== o.ref))}>×</button>
        </div>
      ))}
    </div>
  )
}

function AlertsToggle() {
  const [perm, setPerm] = useState(() => ('Notification' in window ? Notification.permission : 'denied'))
  if (perm !== 'default') return null
  return (
    <button type="button" className="flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-gold hover:bg-white/10"
      onClick={async () => setPerm(await Notification.requestPermission())}><BellRing size={17} />Turn on alerts</button>
  )
}

// ---------- shell ----------

function AdminShell() {
  const { catalog, live } = useCatalog()
  const staff = useStaff()
  const nav = [
    { to: '/admin', label: 'Dashboard', icon: BarChart3, end: true },
    { to: '/admin/orders', label: 'Orders', icon: ClipboardList },
    { to: '/admin/menu', label: 'Menu', icon: Pizza },
    { to: '/admin/promotions', label: 'Promotions', icon: Tag },
    { to: '/admin/settings', label: 'Settings', icon: Settings },
    ...(staff.role === 'owner' ? [{ to: '/admin/staff', label: 'Staff', icon: Users }] : []),
  ]
  return (
    <div className="min-h-dvh bg-[#f6f3ee] md:grid md:grid-cols-[220px_1fr]">
      {live && <NewOrderAlerts />}
      <aside className="no-print sticky top-0 z-20 bg-ink text-white md:h-dvh">
        <div className="flex items-center justify-between gap-2 p-4 md:block">
          <p className="font-display text-lg font-semibold">{catalog.settings.name}</p>
          <p className="truncate text-xs text-white/60 md:mt-1">{live ? staff.email : 'Staff dashboard · demo mode'}</p>
        </div>
        <nav className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-col md:px-3" aria-label="Admin">
          {nav.map(({ to, label, icon: Icon, end }) => (
            <NavLink key={to} to={to} end={end} className={({ isActive }) =>
              `flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold ${isActive ? 'bg-white text-ink' : 'text-white/80 hover:bg-white/10'}`}>
              <Icon size={17} />{label}
            </NavLink>
          ))}
          {live && <AlertsToggle />}
          <Link to="/" className="flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10 md:mt-4"><Store size={17} />View shop</Link>
          <button type="button" onClick={staff.signOut}
            className="flex shrink-0 items-center gap-2 rounded-xl px-3 py-2 text-sm font-semibold text-white/80 hover:bg-white/10"><LogOut size={17} />{live ? 'Sign out' : 'Lock'}</button>
        </nav>
      </aside>
      <main className="min-w-0 p-4 sm:p-8">
        <Routes>
          <Route index element={<Dashboard />} />
          <Route path="orders" element={<OrdersList />} />
          <Route path="orders/:ref" element={<OrderDetail />} />
          <Route path="import" element={<ImportOrder />} />
          <Route path="menu" element={<MenuAdmin />} />
          <Route path="promotions" element={<PromotionsAdmin />} />
          <Route path="settings" element={<SettingsAdmin />} />
          {staff.role === 'owner' && <Route path="staff" element={<StaffAdmin />} />}
        </Routes>
      </main>
    </div>
  )
}

export default function AdminApp() {
  const { live } = useCatalog()
  const Gate = live ? LiveStaffGate : DemoGate
  return <Gate><AdminShell /></Gate>
}
