import { Loader2, Trash2, UserPlus } from 'lucide-react'
import { useCallback, useEffect, useState } from 'react'
import { useDocumentTitle } from '../components/ui'
import { useStaff } from './AdminApp'
import { inviteStaff, listStaff, removeStaff, type StaffMember, type StaffRole } from './staffBackend'

/** Owner-only: who can sign in to the staff dashboard. */
export default function StaffAdmin() {
  const me = useStaff()
  const [members, setMembers] = useState<StaffMember[] | null>(null)
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<StaffRole>('staff')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null)
  useDocumentTitle('Staff')

  const load = useCallback(() => listStaff().then(setMembers).catch((e) => setMsg({ text: (e as Error).message, error: true })), [])
  useEffect(() => { load() }, [load])

  const add = async (e: React.FormEvent) => {
    e.preventDefault()
    setBusy(true); setMsg(null)
    try {
      const result = await inviteStaff(email, role)
      setMsg({ text: result === 'added'
        ? `${email} can sign in now.`
        : `${email} is approved. Ask them to open the staff page, tap “Create an account” with this email, and confirm the email we send them.` })
      setEmail('')
      await load()
    } catch (err) { setMsg({ text: (err as Error).message, error: true }) } finally { setBusy(false) }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <h1 className="text-3xl font-extrabold">Staff</h1>
      <p className="text-sm text-ink-soft">
        Everyone on this list can see orders and change the menu. <strong>Owners</strong> can also add and remove staff.
        Staff sign in at <span className="break-all font-mono">{location.origin}{location.pathname}#/admin</span>.
      </p>

      <form onSubmit={add} className="card grid gap-3 p-5 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <label className="text-sm font-semibold">Email
          <input type="email" required className="field mt-1" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" />
        </label>
        <label className="text-sm font-semibold">Role
          <select className="field mt-1" value={role} onChange={(e) => setRole(e.target.value as StaffRole)}>
            <option value="staff">Staff</option><option value="owner">Owner</option>
          </select>
        </label>
        <button type="submit" disabled={busy} className="btn-primary">{busy ? <Loader2 size={18} className="animate-spin" /> : <UserPlus size={18} />}Add</button>
      </form>
      {msg && <p role={msg.error ? 'alert' : 'status'} className={`rounded-2xl p-4 text-sm ${msg.error ? 'bg-brand-soft text-brand-dark' : 'bg-cream'}`}>{msg.text}</p>}

      <ul className="card divide-y divide-ink/5">
        {members === null && <li className="p-5 text-ink-soft">Loading…</li>}
        {members?.map((m) => (
          <li key={`${m.email}-${m.pending}`} className="flex flex-wrap items-center gap-3 p-4 text-sm">
            <span className="min-w-0 flex-1 truncate font-semibold">{m.email}{m.email === me.email && <span className="ml-2 text-ink-soft">(you)</span>}</span>
            {m.pending && <span className="rounded-full bg-[#fdf3e3] px-2.5 py-1 text-xs font-bold text-[#7a4a0c]">Waiting for sign-up</span>}
            <span className="rounded-full bg-cream px-2.5 py-1 text-xs font-bold capitalize">{m.role}</span>
            {m.email !== me.email && (
              <button type="button" className="p-2 text-brand" aria-label={`Remove ${m.email}`} onClick={async () => {
                if (!confirm(`Remove ${m.email}? They will lose access straight away.`)) return
                try { await removeStaff(m.email); await load() } catch (err) { setMsg({ text: (err as Error).message, error: true }) }
              }}><Trash2 size={18} /></button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
