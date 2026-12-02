/* eslint-disable react-refresh/only-export-components */
import { createStore, del, get, set } from 'idb-keyval'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { CATALOG_VERSION, defaultCatalog } from '../data/catalog'
import { fetchRemoteCatalog, hasBackend } from '../lib/backend'
import type { Catalog } from '../lib/types'

/**
 * Where the menu came from:
 *  live       the back end's database (shared by every customer and staff device)
 *  published  public/catalog.json on the website (demo mode)
 *  local      unpublished edits saved in this browser (demo mode)
 *  built-in   src/data/menu.ts
 */
export type CatalogSource = 'live' | 'built-in' | 'published' | 'local'

interface CatalogContextValue {
  catalog: Catalog
  /** where the current catalog came from */
  source: CatalogSource
  hasLocalEdits: boolean
  ready: boolean
  /** true when menu changes publish straight to the back end */
  live: boolean
  /** the last publish failed (back end only) */
  publishError: string
  /** demo mode: save in this browser. Back end: publish for everyone (throws on failure). */
  saveCatalog: (next: Catalog) => Promise<void>
  discardLocalEdits: () => Promise<void>
}

const CatalogContext = createContext<CatalogContextValue | null>(null)
const kv = createStore('pizza-pwa-catalog', 'kv')

/** Minimal structural check so a broken catalog never takes the menu down. */
export function isCatalog(v: unknown): v is Catalog {
  const c = v as Catalog
  return !!c && typeof c === 'object' && !!c.settings && typeof c.settings.name === 'string'
    && [c.products, c.categories, c.toppings, c.crusts, c.sizes, c.promotions].every(Array.isArray)
}

/** Fill in fields added in newer versions so old exports keep working. */
function upgrade(c: Catalog): Catalog {
  return { ...defaultCatalog, ...c, settings: { ...defaultCatalog.settings, ...c.settings }, version: CATALOG_VERSION }
}

async function loadPublishedJson(): Promise<Catalog | null> {
  try {
    const res = await fetch('./catalog.json', { cache: 'no-cache' })
    if (res.ok && res.headers.get('content-type')?.includes('json')) {
      const data = await res.json()
      if (isCatalog(data)) return upgrade(data)
    }
  } catch { /* offline or no published catalog */ }
  return null
}

const publishMessage = (err: unknown) => {
  const m = err instanceof Error ? err.message : String(err)
  if (m.includes('catalog_conflict')) return 'Someone else changed the menu at the same time. Reload the page to see their changes, then make yours again.'
  if (m.includes('not_staff')) return 'Your account is not allowed to change the menu.'
  if (/fetch|network/i.test(m)) return 'Could not reach the server, so the change was NOT published. Check the internet connection and try again.'
  return `The change was NOT published: ${m}`
}

export function CatalogProvider({ children }: { children: ReactNode }) {
  const live = hasBackend()
  const [catalog, setCatalog] = useState<Catalog>(defaultCatalog)
  const [published, setPublished] = useState<Catalog | null>(null)
  const [source, setSource] = useState<CatalogSource>('built-in')
  const [ready, setReady] = useState(false)
  const [publishError, setPublishError] = useState('')
  /** updated_at of the live menu this device last saw, for conflict detection */
  const remoteStamp = useRef<string | null>(null)
  const catalogRef = useRef(catalog)
  useEffect(() => { catalogRef.current = catalog }, [catalog])

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      if (live) {
        // Live menu first; the cached copy keeps the menu working offline.
        try {
          const remote = await fetchRemoteCatalog()
          if (cancelled) return
          if (remote && isCatalog(remote.catalog)) {
            remoteStamp.current = remote.updatedAt
            setCatalog(upgrade(remote.catalog)); setSource('live'); setReady(true)
            set('remote', remote, kv).catch(() => {})
            return
          }
        } catch {
          const cached = await get<{ catalog: Catalog; updatedAt: string }>('remote', kv).catch(() => undefined)
          if (cancelled) return
          if (cached && isCatalog(cached.catalog)) {
            remoteStamp.current = cached.updatedAt
            setCatalog(upgrade(cached.catalog)); setSource('live'); setReady(true)
            return
          }
        }
        // Nothing published to the back end yet: show the website's menu until staff publish one.
        const pub = await loadPublishedJson()
        if (cancelled) return
        setPublished(pub)
        if (pub) { setCatalog(pub); setSource('published') }
        setReady(true)
        return
      }

      const pub = await loadPublishedJson()
      let local: Catalog | null = null
      try {
        const saved = await get<{ catalog: Catalog }>('catalog', kv)
        if (saved && isCatalog(saved.catalog)) local = upgrade(saved.catalog)
      } catch { /* IndexedDB unavailable (private mode) */ }
      if (cancelled) return
      setPublished(pub)
      if (local) { setCatalog(local); setSource('local') }
      else if (pub) { setCatalog(pub); setSource('published') }
      setReady(true)
    })()
    return () => { cancelled = true }
  }, [live])

  const saveCatalog = useCallback(async (next: Catalog) => {
    if (live) {
      setPublishError('')
      // Show the change at once (switches feel instant on slow connections); undo it if publishing fails.
      const previous = catalogRef.current
      setCatalog(next)
      try {
        const { publishCatalog } = await import('../admin/staffBackend')
        const updatedAt = await publishCatalog(next, remoteStamp.current)
        remoteStamp.current = updatedAt
        setSource('live')
        set('remote', { catalog: next, updatedAt }, kv).catch(() => {})
      } catch (err) {
        setCatalog(previous)
        const msg = publishMessage(err)
        setPublishError(msg)
        throw new Error(msg, { cause: err })
      }
      return
    }
    setCatalog(next)
    setSource('local')
    await set('catalog', { savedAt: new Date().toISOString(), catalog: next }, kv)
  }, [live])

  const discardLocalEdits = useCallback(async () => {
    await del('catalog', kv)
    setCatalog(published ?? defaultCatalog)
    setSource(published ? 'published' : 'built-in')
  }, [published])

  const value = useMemo(
    () => ({ catalog, source, hasLocalEdits: source === 'local', ready, live, publishError, saveCatalog, discardLocalEdits }),
    [catalog, source, ready, live, publishError, saveCatalog, discardLocalEdits],
  )
  return <CatalogContext.Provider value={value}>{children}</CatalogContext.Provider>
}

export function useCatalog(): CatalogContextValue {
  const ctx = useContext(CatalogContext)
  if (!ctx) throw new Error('useCatalog must be used inside CatalogProvider')
  return ctx
}
