import { Component, useEffect, useState } from 'react'
import { supabase } from './supabaseClient'

// =====================================================================
//  WHO CAN DO WHAT
//  Payments are confirmed in a circle, and nobody confirms their own:
//    Chairperson's payment -> Treasurer confirms
//    Treasurer's payment   -> Secretary confirms
//    Secretary's payment   -> Chairperson confirms
//    Member's payment      -> Treasurer confirms (after the member says Yes if the Treasurer recorded it)
//  Loan repayments follow the same circle.
//  Loans: the Chairperson approves; the Treasurer approves the Chairperson's loan; nobody approves their own.
//  Secretary / Chairperson / Organizer: add + edit members, change the meeting.
//  Chairperson / Organizer: monthly amount, group details. Only the Chairperson changes roles.
//  Organizer: started the chama while waiting for the real Chair (acts as Treasurer). Chair claims it later.
//  Deleting payments, loans, repayments or the chama: Chairperson only, after the chama is marked 'broken'.
// =====================================================================

const DEFAULT_PIN = '111111'

// CHANGE THIS to the WhatsApp / phone number members can contact for help or to correct their data
const SUPPORT_CONTACT = '07XXXXXXXX'

const styles = {
  page: { padding: 20, fontFamily: 'sans-serif', maxWidth: 680, margin: '0 auto' },
  input: { padding: 10, border: '1px solid #ccc', borderRadius: 6, flex: 1, minWidth: 140 },
  button: { padding: '10px 16px', border: 'none', borderRadius: 6, background: '#11998e', color: 'white', fontWeight: 600, cursor: 'pointer' },
  grey: { padding: '10px 16px', border: 'none', borderRadius: 6, background: '#999', color: 'white', fontWeight: 600, cursor: 'pointer' },
  small: { padding: '6px 12px', border: 'none', borderRadius: 6, color: 'white', fontWeight: 600, cursor: 'pointer' },
  row: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, padding: '12px 14px', borderBottom: '1px solid #eee', flexWrap: 'wrap' },
  box: { border: '1px solid #eee', borderRadius: 10, overflow: 'hidden', marginBottom: 16 },
  card: { background: '#f7faf9', border: '1px solid #e3efec', borderRadius: 10, padding: 14, marginBottom: 16 },
}
const del = { ...styles.small, background: '#c0392b' }
const edit = { ...styles.small, background: '#2d6cdf' }
const ok = { ...styles.small, background: '#11998e' }

// ---------- roles ----------
const ROLES = [
  { value: 'chairperson', label: 'Chairperson' },
  { value: 'treasurer', label: 'Treasurer' },
  { value: 'secretary', label: 'Secretary' },
  { value: 'organizer', label: 'Organizer' }, // started the chama before the real Chair joined
  { value: 'member', label: 'Member' },
]
const OFFICIAL = ['chairperson', 'treasurer', 'secretary', 'organizer']
const roleOf = (m) => (m?.role === 'chairlady' ? 'chairperson' : m?.role || 'member') // 'chairlady' = old name
const roleLabel = (r) => ROLES.find((x) => x.value === r)?.label || 'Member'

// ---------- helpers ----------
const fail = (msg) => { throw new Error(msg) }
const kes = (n) => `KES ${Number(n || 0).toLocaleString()}`
const pad = (n) => String(n).padStart(2, '0')
const monthKeyOf = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}`
const thisMonth = () => monthKeyOf(new Date())
const todayISO = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` }
const monthLabel = (key) => {
  if (!key) return 'No month'
  const [y, m] = key.split('-')
  return new Date(Number(y), Number(m) - 1, 1).toLocaleString('en-GB', { month: 'long', year: 'numeric' })
}
const fmtDate = (s) =>
  new Date(String(s).length === 10 ? s + 'T00:00:00' : s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
const recentMonths = () => {
  const now = new Date()
  return Array.from({ length: 12 }, (_, i) => monthKeyOf(new Date(now.getFullYear(), now.getMonth() - i, 1)))
}
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const fmtWhen = (iso) => {
  const d = new Date(iso)
  if (isNaN(d)) return ''
  let h = d.getHours()
  const ap = h >= 12 ? 'PM' : 'AM'
  h = h % 12 || 12
  return `${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}, ${h}:${pad(d.getMinutes())} ${ap}`
}
const toInputValue = (iso) => {
  const d = new Date(iso)
  if (isNaN(d)) return ''
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

// meetings can be in person, online, or both
const meetingType = (c) => c?.meeting_type || 'in_person'
const MEETING_TYPES = [
  { value: 'in_person', label: 'Physical' },
  { value: 'online', label: 'Virtual' },
  { value: 'both', label: 'Hybrid' },
]
const meetingTypeLabel = (t) => MEETING_TYPES.find((x) => x.value === t)?.label || 'Physical'
// only https links are accepted (returns a URL object, or null)
const safeLink = (u) => { try { const x = new URL(String(u || '').trim()); return x.protocol === 'https:' ? x : null } catch { return null } }
const hostIs = (u, ...domains) => domains.some((d) => u.hostname === d || u.hostname.endsWith('.' + d))
const isZoom = (u) => !!u && hostIs(u, 'zoom.us', 'zoomgov.com')
const safeZoom = (u) => { const x = safeLink(u); return isZoom(x) ? x : null }
const safeWhatsApp = (u) => { const x = safeLink(u); return x && hostIs(x, 'whatsapp.com', 'wa.me') ? x : null }
// Kenyan phone -> 0712345678 (or null if invalid)
const cleanPhone = (p) => {
  const s = String(p).replace(/[\s-]/g, '')
  if (!/^(0|\+?254)[17]\d{8}$/.test(s)) return null
  const d = s.replace(/\D/g, '')
  return d.startsWith('254') ? '0' + d.slice(3) : d
}

// remembers which chama (member row) this tab is using, for people who are in more than one chama
const sess = {
  get: () => { try { return sessionStorage.getItem('chama_member_id') } catch { return null } },
  set: (v) => { try { sessionStorage.setItem('chama_member_id', v) } catch {} },
  clear: () => { try { sessionStorage.removeItem('chama_member_id') } catch {} },
}

// payment / repayment status: pending_member = Treasurer recorded it, the member must say Yes/No;
// pending_treasurer / pending_secretary / pending_chairperson = waiting for that official;
// old rows with no status count as confirmed
const pstatus = (p) => {
  if (p.status === 'pending') return 'pending_treasurer' // old rows
  if (['pending_member', 'pending_treasurer', 'pending_secretary', 'pending_chairperson', 'rejected', 'confirmed', 'deleted'].includes(p.status)) return p.status
  return 'confirmed'
}
// Who must confirm this payer? Circle: Chair -> Treasurer, Treasurer -> Secretary, Secretary -> Chair, Member -> Treasurer
const confirmerRoleFor = (payer) => {
  const r = roleOf(payer)
  if (r === 'chairperson') return 'treasurer'
  if (r === 'treasurer') return 'secretary'
  if (r === 'secretary') return 'chairperson'
  return 'treasurer'
}
const confirmerLabelFor = (p) => {
  const s = pstatus(p)
  if (s === 'pending_treasurer') return 'Treasurer'
  if (s === 'pending_secretary') return 'Secretary'
  if (s === 'pending_chairperson') return 'Chairperson'
  return ''
}

// ---------- loan maths ----------
const parseISO = (s) => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); return { y, m: m - 1, d } }
// Every month that has STARTED counts in full; the first month always counts.
const monthsOpen = (fromISO, toISO) => {
  const a = parseISO(fromISO)
  const b = parseISO(toISO)
  const diff = (b.y - a.y) * 12 + (b.m - a.m)
  const completed = Math.max(0, diff - (b.d < a.d ? 1 : 0))
  const last = new Date(a.y, a.m + completed + 1, 0).getDate()
  const anniversary = new Date(a.y, a.m + completed, Math.min(a.d, last))
  const end = new Date(b.y, b.m, b.d)
  return Math.max(1, end > anniversary ? completed + 1 : completed)
}
// reps = CONFIRMED repayments only
function loanInfo(loan, reps) {
  const principal = loan.amount
  const rate = Number(loan.interest_percent || 0)
  const monthly = loan.interest_type === 'monthly'
  const owedAt = (dateISO) => principal + Math.round(((principal * rate) / 100) * (monthly ? monthsOpen(loan.loan_date, dateISO) : 1))
  const sorted = [...reps].sort((x, y) => String(x.paid_on).localeCompare(String(y.paid_on)) || String(x.created_at).localeCompare(String(y.created_at)))
  const repaid = sorted.reduce((s, r) => s + r.amount, 0)
  let cum = 0
  let clearedOn = null
  for (const r of sorted) { cum += r.amount; if (cum >= owedAt(r.paid_on)) { clearedOn = r.paid_on; break } }
  const asOf = clearedOn || todayISO()
  const owed = owedAt(asOf)
  const balance = Math.max(owed - repaid, 0)
  return { owed, repaid, balance, cleared: balance <= 0, interest: owed - principal, months: monthly ? monthsOpen(loan.loan_date, asOf) : null, monthly, rate }
}

// =====================================================================
//  LOGIN SCREENS
// =====================================================================
function Shell({ title, children }) {
  return (
    <div style={{ ...styles.page, maxWidth: 420 }}>
      <h1 style={{ textAlign: 'center' }}>ChamaHarvest 💰</h1>
      <div style={{ border: '1px solid #e3efec', borderRadius: 14, padding: 20, background: 'white' }}>
        <h2 style={{ marginTop: 0 }}>{title}</h2>
        {children}
      </div>
    </div>
  )
}
const full = { ...styles.input, width: '100%', boxSizing: 'border-box', marginBottom: 10, flex: 'none' }

// short privacy notice shown where people sign up
function PrivacyNote() {
  return (
    <p style={{ fontSize: 12, color: '#666', margin: '0 0 12px', lineHeight: 1.45 }}>
      ChamaHarvest keeps your name, your phone number and your chama's contribution and loan records so your chama can track its money.
      It does not hold or move your money. Members of your chama can see each other's names and whether each person has paid this month;
      only you and your chama's officials can see your payment details. We do not sell your data or share it outside your chama.
      By continuing you agree to this. To correct or delete your data, contact {SUPPORT_CONTACT}.
    </p>
  )
}

// one place decides the fake email Supabase Auth uses for a phone number (must match DOMAIN in the Edge Function)
const AUTH_DOMAIN = 'chama.local'
const authEmail = (phone) => `${phone}@${AUTH_DOMAIN}`

// talks to the chama-admin Edge Function (create chama, join, add member, PIN reset, claim chair, delete chama)
async function callAdmin(action, payload) {
  const { data, error } = await supabase.functions.invoke('chama-admin', { body: { action, ...payload } })
  if (error) throw new Error(error.message)
  if (data?.error) throw new Error(data.error)
  return data
}
async function signInWith(ph, pin) {
  const { error } = await supabase.auth.signInWithPassword({ email: authEmail(ph), password: pin })
  if (error) throw new Error('Account created, but login failed: ' + error.message)
}

function SplashScreen() {
  return (
    <div style={{
      height: '100vh', display: 'flex', flexDirection: 'column',
      alignItems: 'center', justifyContent: 'center',
      background: 'linear-gradient(180deg, #11998e 0%, #0a6b63 100%)',
      color: 'white', textAlign: 'center', animation: 'splashFade 2.5s ease'
    }}>
      <div style={{ fontSize: 80, animation: 'splashPop 0.8s ease' }}>💰</div>
      <div style={{ fontSize: 36, fontWeight: 800, letterSpacing: 1, marginTop: 10 }}>ChamaHarvest</div>
      <div style={{ fontSize: 14, opacity: 0.9, marginTop: 6 }}>Grow together. Save together.</div>
      <style>{`
        @keyframes splashPop { 0% { transform: scale(0.5); opacity: 0 } 100% { transform: scale(1); opacity: 1 } }
        @keyframes splashFade { 0% { opacity: 0 } 20% { opacity: 1 } 80% { opacity: 1 } 100% { opacity: 1 } }
      `}</style>
    </div>
  )
}

function LoginScreen({ onLoggedIn, goForgot, goCreate, goJoin, goOrganizer }) {
  // If they ticked Remember Me last time, phone is already filled
  const [phone, setPhone] = useState(() => {
    try { return localStorage.getItem('chama_phone') || '' } catch { return '' }
  })
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [choices, setChoices] = useState(null)
  const [remember, setRemember] = useState(() => {
    try { return localStorage.getItem('chama_remember') === '1' } catch { return true }
  })

   async function submit(e) {
    e.preventDefault()
    setError('')
    const ph = cleanPhone(phone)
    if (!ph) return setError('Enter your phone number, e.g. 0712345678.')
    if (!/^\d{6}$/.test(pin)) return setError('PIN is 6 numbers.')
    setBusy(true)
    try {
      const { data: auth, error: aerr } = await supabase.auth.signInWithPassword({ email: authEmail(ph), password: pin })
      if (aerr) return setError('Wrong phone number or PIN. Use "Forgot PIN?" if you forgot it.')
      const { data, error } = await supabase.from('members').select('*').eq('auth_user_id', auth.user.id)
      if (error) { await supabase.auth.signOut(); return setError('Could not load your account: ' + error.message) }
      const matches = (data || []).filter((m) => !m.status || m.status === 'active')
      if (matches.length === 0) { await supabase.auth.signOut(); return setError('No active membership found for this number.') }

      // Remember me - save choice
            // Remember me - save phone so next time it's autofilled
      try {
        if (remember) {
          localStorage.setItem('chama_remember', '1')
          localStorage.setItem('chama_phone', ph) // ph = cleaned phone e.g. 0712345678
        } else {
          localStorage.removeItem('chama_remember')
          localStorage.removeItem('chama_phone')
        }
      } catch {}

      if (matches.length === 1) return onLoggedIn(matches[0])
      const { data: cs } = await supabase.from('chamas').select('id,name').in('id', matches.map((m) => m.chama_id))
      setChoices(matches.map((m) => ({ member: m, name: cs?.find((c) => c.id === m.chama_id)?.name || 'Chama', role: roleLabel(roleOf(m)) })))
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  if (choices) {
    return (
      <Shell title="Which chama?">
        {choices.map((c) => (
          <button key={c.member.id} onClick={() => onLoggedIn(c.member)} style={{ ...styles.button, width: '100%', marginBottom: 8 }}>{c.name} · {c.role}</button>
        ))}
      </Shell>
    )
  }

  return (
    <Shell title="Log in">
      <form onSubmit={submit}>
        <input placeholder="Phone e.g. 0712345678" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={full} />
        <input placeholder="PIN (6 numbers)" type="password" inputMode="numeric" maxLength={6} autoComplete="off"
         value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} style={full} />
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, marginBottom: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
          Remember me on this phone
        </label> 
        <button type="submit" disabled={busy} style={{ ...styles.button, width: '100%' }}>{busy ? 'Logging in...' : 'Log in'}</button>
      </form>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      <p style={{ textAlign: 'center', marginBottom: 4 }}>
        <button onClick={goForgot} style={{ background: 'none', border: 'none', color: '#2d6cdf', cursor: 'pointer', fontSize: 15 }}>Forgot PIN?</button>
      </p>
      <div style={{ borderTop: '1px solid #eee', marginTop: 14, paddingTop: 14 }}>
        <div style={{ fontWeight: 700, textAlign: 'center', marginBottom: 10 }}>New here? Pick your path</div>
        <button onClick={goCreate} style={{ ...styles.button, width: '100%', marginBottom: 8 }}>
          A) Create a chama<div style={{ fontSize: 12, fontWeight: 400 }}>For Chair / Treasurer / Secretary</div>
        </button>
        <button onClick={goJoin} style={{ ...styles.button, width: '100%', marginBottom: 8, background: '#2d6cdf' }}>
          B) Join a chama<div style={{ fontSize: 12, fontWeight: 400 }}>For members. You need the Join Code</div>
        </button>
        <button onClick={goOrganizer} style={{ ...styles.button, width: '100%', background: '#8a5a00' }}>
          C) My chama is not here yet<div style={{ fontSize: 12, fontWeight: 400 }}>Start it anyway and invite your Chair</div>
        </button>
      </div>
    </Shell>
  )
}

function ForgotScreen({ onBack }) {
  const [phone, setPhone] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [sent, setSent] = useState(false)

  async function submit(e) {
    e.preventDefault()
    setError('')
    const ph = cleanPhone(phone)
    if (!ph) return setError('Enter your phone number, e.g. 0712345678.')
    setBusy(true)
    try {
      await callAdmin('request_reset', { phone: ph })
      setSent(true) // same message whether or not the number exists
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Forgot PIN?">
      {sent ? (
        <>
          <p>Request sent. If this number is registered, the Chairperson, Secretary or Treasurer will see it. Any one of them can approve it.</p>
          <p>After approval, log in with PIN <b>{DEFAULT_PIN}</b> and you will be asked to choose a new PIN.</p>
        </>
      ) : (
        <form onSubmit={submit}>
          <p style={{ color: '#666', marginTop: 0 }}>Enter the phone number you registered with.</p>
          <input placeholder="Phone e.g. 0712345678" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={full} />
          <button type="submit" disabled={busy} style={{ ...styles.button, width: '100%' }}>{busy ? 'Sending...' : 'Request PIN reset'}</button>
          {error && <p style={{ color: 'red' }}>{error}</p>}
        </form>
      )}
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <button onClick={onBack} style={{ background: 'none', border: 'none', color: '#2d6cdf', cursor: 'pointer', fontSize: 15 }}>← Back to log in</button>
      </p>
    </Shell>
  )
}

function ChangePinScreen({ member, onDone }) {
  const [choice, setChoice] = useState(null) // null = ask, 'change' = show form
  const [pin1, setPin1] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  // Keep the PIN Chair gave them - just turn off must_change_pin
  async function keepPin() {
    setBusy(true)
    try {
      const { data, error } = await supabase.from('members').update({ must_change_pin: false }).eq('id', member.id).select()
      if (error) throw error
      onDone(data[0])
    } catch (err) { setError(err.message); setBusy(false) }
  }

  async function submit(e) {
    e.preventDefault()
    setError('')
    if (!/^\d{6}$/.test(pin1)) return setError('PIN must be exactly 6 numbers.')
    if (pin1 === DEFAULT_PIN) return setError(`Please choose a PIN other than ${DEFAULT_PIN}.`)
    if (pin1 !== pin2) return setError('The two PINs do not match.')
    setBusy(true)
    try {
      const { error: uerr } = await supabase.auth.updateUser({ password: pin1 })
      if (uerr) throw uerr
      const { data, error } = await supabase.from('members').update({ must_change_pin: false }).eq('auth_user_id', member.auth_user_id).select()
      if (error) throw error
      const mine = (data || []).find((r) => r.id === member.id)
      if (!mine) throw new Error('Could not save your PIN. Please try again.')
      onDone(mine)
    } catch (err) { setError(err.message); setBusy(false) }
  }

  // FIRST SCREEN - Ask Keep or Change
  if (choice === null) {
    return (
      <Shell title="Keep your PIN?">
        <p style={{ color: '#666', marginTop: 0 }}>Hi {member.full_name}. The Chair / Secretary gave you a PIN to log in with.</p>
        <p>Do you want to <b>keep that PIN</b> or <b>choose your own</b>?</p>
        <button onClick={keepPin} disabled={busy} style={{ ...styles.button, width: '100%', marginBottom: 8 }}>{busy ? 'Saving...' : 'Keep the PIN I was given'}</button>
        <button onClick={() => setChoice('change')} style={{ ...styles.button, width: '100%', background: '#2d6cdf' }}>Choose my own PIN</button>
        <p style={{ fontSize: 12, color: '#888' }}>If you keep it, anyone who knows it can log in as you. Safer to choose your own that only you know.</p>
        {error && <p style={{ color: 'red' }}>{error}</p>}
      </Shell>
    )
  }

  // SECOND SCREEN - Only if they tapped Choose my own
  return (
    <Shell title="Choose a new PIN">
      <p style={{ color: '#666', marginTop: 0 }}>Hi {member.full_name}. Choose your own 6-number PIN. Only you should know it.</p>
      <form onSubmit={submit}>
        <input placeholder="New 6-digit PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin1} onChange={(e) => setPin1(e.target.value.replace(/\D/g, '').slice(0, 6))} style={full} />
        <input placeholder="Type it again" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin2} onChange={(e) => setPin2(e.target.value.replace(/\D/g, '').slice(0, 6))} style={full} />
        <button type="submit" disabled={busy} style={{ ...styles.button, width: '100%' }}>{busy ? 'Saving...' : 'Save PIN and continue'}</button>
      </form>
      {error && <p style={{ color: 'red' }}>{error}</p>}
    </Shell>
  )
}

// ---------- where members send money (Pochi / Till / Paybill) ----------
const PAY_TYPES = [
  { value: 'Pochi', label: 'Pochi la Biashara' },
  { value: 'Till', label: 'Till Number' },
  { value: 'Paybill', label: 'Paybill Number' },
]
const payTypeLabel = (t) => PAY_TYPES.find((x) => x.value === t)?.label || t || ''
// returns { number, name } when valid, or { error }
function checkPayDetails(type, rawNumber, rawName) {
  const name = String(rawName || '').trim()
  let raw = String(rawNumber || '').trim()
  if (!PAY_TYPES.some((x) => x.value === type)) return { error: 'Choose Pochi la Biashara, Till Number or Paybill Number.' }
  if (!raw) return { error: 'Enter the number members will send money to.' }
  raw = raw.replace(/^(till|paybill|pochi)\s*(number|no\.?)?\s*/i, '') // allow "Till 123456"
  let number
  if (type === 'Pochi') {
    number = cleanPhone(raw)
    if (!number) return { error: 'A Pochi la Biashara number is a phone number, e.g. 0712345678.' }
  } else {
    number = raw.replace(/\s/g, '')
    if (!/^\d{5,7}$/.test(number)) return { error: `A ${type} number is 5 to 7 digits, e.g. 123456.` }
  }
  if (!name) return { error: 'Enter the name that shows on that number, e.g. Mary.' }
  return { number, name }
}
// fire-and-forget WhatsApp message (see whatsapp-server.js). Never blocks or breaks the action.
const notify = (event, id) => {
  try {
    fetch('/api/notify', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event, id }) }).catch(() => {})
  } catch { /* ignore */ }
}

// ---------- join codes + invites ----------
const makeJoinCode = (chamaName) => {
  const word = (String(chamaName).toUpperCase().match(/[A-Z]+/g) || ['CHAMA'])[0].slice(0, 6) || 'CHAMA'
  return `${word}-${Math.floor(1000 + Math.random() * 9000)}`
}
const normCode = (c) => String(c || '').trim().toUpperCase().replace(/\s+/g, '-')
// links from WhatsApp / SMS: ?join=CODE  (and &chair=CHAIRCODE for the Chair's invite)
const urlParams = (() => { try { return new URLSearchParams(window.location.search) } catch { return new URLSearchParams() } })()
const INVITE = { join: normCode(urlParams.get('join')), chair: String(urlParams.get('chair') || '').trim().toUpperCase() }

const useCopy = () => {
  const [copied, setCopied] = useState(false)
  const copy = async (text) => {
    try { await navigator.clipboard.writeText(text) } catch {
      try { const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); document.body.removeChild(t) } catch { /* ignore */ }
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000)
  }
  return [copied, copy]
}

function InvitePanel({ chama, canChairInvite }) {
  const [phone, setPhone] = useState('')
  const [copied, copy] = useCopy()
  if (!chama?.join_code) return null
  const origin = (() => { try { return window.location.origin } catch { return '' } })()
  const ph = cleanPhone(phone)
  const text = (link) => `Hi, I'm using ChamaHarvest to track our chama. Click here to join/claim our chama: ${link}\nCode: ${chama.join_code}`
  const memberLink = `${origin}/?join=${encodeURIComponent(chama.join_code)}`
  const chairLink = chama.chair_code ? `${memberLink}&chair=${encodeURIComponent(chama.chair_code)}` : memberLink
  const wa = (link) => `https://wa.me/${ph ? '254' + ph.slice(1) : ''}?text=${encodeURIComponent(text(link))}`
  const link = { ...styles.button, display: 'inline-block', textDecoration: 'none', textAlign: 'center' }
  return (
    <div style={{ ...styles.card, background: '#eef5ff', border: '1px solid #c9dcf7' }}>
      <div style={{ fontWeight: 700 }}>Invite people</div>
      <div style={{ marginTop: 6 }}>
        Join Code: <b style={{ fontSize: 18, letterSpacing: 1 }}>{chama.join_code}</b>{' '}
        <button onClick={() => copy(chama.join_code)} style={{ ...styles.small, background: '#2d6cdf' }}>{copied ? 'Copied!' : 'Copy'}</button>
      </div>
      <input placeholder="Their phone (optional) e.g. 0712345678" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={{ ...styles.input, width: '100%', boxSizing: 'border-box', margin: '10px 0' }} />
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {canChairInvite && <a href={wa(chairLink)} target="_blank" rel="noreferrer" style={link}>Invite Chair on WhatsApp</a>}
        <a href={wa(memberLink)} target="_blank" rel="noreferrer" style={{ ...link, background: '#25a244' }}>Invite Treasurer / Secretary / members on WhatsApp</a>
        {canChairInvite && <a href={`sms:${ph || ''}?&body=${encodeURIComponent(text(chairLink))}`} style={{ ...link, background: '#666' }}>Send SMS to Chair</a>}
      </div>
      <p style={{ fontSize: 12, color: '#666', marginBottom: 0 }}>
        WhatsApp and SMS open on your phone with the message ready. Tap Send. The Chair link also carries the secret Chair code, so only share it with the real Chair.{' '}
        <button onClick={() => copy(text(canChairInvite ? chairLink : memberLink))} style={{ background: 'none', border: 'none', color: '#2d6cdf', cursor: 'pointer', padding: 0 }}>Copy the message</button>
      </p>
    </div>
  )
}

// shown to people who are not the Organizer while no Chair has confirmed the chama
function ClaimChair({ chama, me, onClaimed, setErr }) {
  const [code, setCode] = useState(INVITE.chair || '')
  const [open, setOpen] = useState(!!INVITE.chair)
  const [busy, setBusy] = useState(false)
  async function claim() {
    setErr(''); setBusy(true)
    try {
      await callAdmin('claim_chair', { chamaId: chama.id, code })
      await onClaimed()
    } catch (e) { setErr(e.message || String(e)) }
    setBusy(false)
  }
  if (!open) return <button onClick={() => setOpen(true)} style={{ ...styles.button, background: '#8a5a00', marginBottom: 12 }}>I am the Chair - Claim This Chama</button>
  return (
    <div style={{ ...styles.card, background: '#fff8e1', border: '1px solid #e0a800' }}>
      <b>Claim this chama as Chair</b>
      <p style={{ margin: '6px 0 10px', color: '#555' }}>Enter the Chair code you were sent. All members, payments and loans stay exactly as they are.</p>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input placeholder="Chair code e.g. CH-482913" value={code} onChange={(e) => setCode(e.target.value)} style={styles.input} />
        <button onClick={claim} disabled={busy} style={styles.button}>{busy ? 'Checking...' : 'Claim this chama'}</button>
      </div>
    </div>
  )
}

function ChangeMyPin({ phone, onClose }) {
  const [oldPin, setOldPin] = useState('')
  const [pin1, setPin1] = useState('')
  const [pin2, setPin2] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)

  async function submit(e) {
    e.preventDefault()
    setError('')
    if (!/^\d{6}$/.test(oldPin)) return setError('Enter your current 6-number PIN.')
    if (!/^\d{6}$/.test(pin1)) return setError('The new PIN must be exactly 6 numbers.')
    if (pin1 === DEFAULT_PIN || pin1 === oldPin) return setError('Choose a different PIN.')
    if (pin1 !== pin2) return setError('The two new PINs do not match.')
    setBusy(true)
    try {
      // confirm the current PIN first, so someone on an unlocked phone cannot change it
      const { error: serr } = await supabase.auth.signInWithPassword({ email: authEmail(phone), password: oldPin })
      if (serr) throw new Error('Your current PIN is not right.')
      const { error: uerr } = await supabase.auth.updateUser({ password: pin1 })
      if (uerr) throw uerr
      setDone(true)
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const digits = (setter) => (e) => setter(e.target.value.replace(/\D/g, '').slice(0, 6))
  return (
    <div style={{ ...styles.card, background: '#fff', border: '1px solid #c9dcf7', marginTop: 14 }}>
      <b>Change my PIN</b>
      {done ? (
        <>
          <p style={{ color: '#0f7a5a' }}>Your PIN has been changed. Use the new one next time you log in.</p>
          <button onClick={onClose} style={styles.button}>Close</button>
        </>
      ) : (
        <form onSubmit={submit} style={{ marginTop: 10 }}>
          <input placeholder="Current PIN" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={oldPin} onChange={digits(setOldPin)} style={full} />
          <input placeholder="New PIN (6 numbers)" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin1} onChange={digits(setPin1)} style={full} />
          <input placeholder="Type the new PIN again" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin2} onChange={digits(setPin2)} style={full} />
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="submit" disabled={busy} style={styles.button}>{busy ? 'Saving...' : 'Save new PIN'}</button>
            <button type="button" onClick={onClose} style={styles.grey}>Cancel</button>
          </div>
          {error && <p style={{ color: 'red' }}>{error}</p>}
        </form>
      )}
    </div>
  )
}

function PayBox({ chama, onFix }) {
  const [copied, setCopied] = useState(false)
  const green = { background: '#e6f7ee', border: '2px solid #1f9d57', borderRadius: 12, padding: '12px 14px', margin: '14px 0 0' }
  if (!chama?.payment_number) {
    return (
      <div style={{ ...green, background: '#fff8e1', border: '2px solid #e0a800' }}>
        <b>Send your contribution to:</b> not set yet.{' '}
        {onFix ? <button onClick={onFix} style={{ ...styles.small, background: '#8a5a00' }}>Add it now</button> : 'Ask the Chairperson to add it.'}
      </div>
    )
  }
  async function copy() {
    const text = chama.payment_number
    try { await navigator.clipboard.writeText(text) } catch {
      try {
        const t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select(); document.execCommand('copy'); document.body.removeChild(t)
      } catch { /* ignore */ }
    }
    setCopied(true); setTimeout(() => setCopied(false), 2000)
  }
  return (
    <div style={green}>
      <div style={{ fontSize: 13, color: '#14663a', fontWeight: 700 }}>Send your contribution to:</div>
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginTop: 6 }}>
        <div style={{ fontSize: 17, fontWeight: 700, color: '#0f4d2b' }}>
          {chama.payment_number} - {payTypeLabel(chama.payment_type)} ({chama.payment_name})
        </div>
        <button onClick={copy} style={{ ...styles.small, background: '#1f9d57' }}>{copied ? 'Copied!' : 'Copy Number'}</button>
      </div>
    </div>
  )
}

function NewChamaScreen({ mode, onBack, onCreated }) {
  const organizer = mode === 'organizer'
  const [chamaName, setChamaName] = useState('')
  const [payType, setPayType] = useState('Pochi')
  const [payNumber, setPayNumber] = useState('')
  const [payName, setPayName] = useState('')
  const [amount, setAmount] = useState('')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    setError('')
    const ph = cleanPhone(phone)
    const amt = Number(amount)
    if (!chamaName.trim()) return setError('Enter the chama name.')
    const pay = checkPayDetails(payType, payNumber, payName)
    if (pay.error) return setError(pay.error)
    if (!Number.isInteger(amt) || amt <= 0) return setError('Enter the monthly amount as a whole number, e.g. 500.')
    if (!name.trim()) return setError('Enter your name.')
    if (!ph) return setError('Enter your phone number, e.g. 0712345678.')
    if (!/^\d{6}$/.test(pin) || pin === DEFAULT_PIN) return setError(`Choose a 6-number PIN (not ${DEFAULT_PIN}).`)
    setBusy(true)
    try {
      const { member } = await callAdmin('create_chama', {
        mode, chamaName: chamaName.trim(), payType, payNumber: pay.number, payName: pay.name,
        amount: amt, name: name.trim(), phone: ph, pin,
      })
      await signInWith(ph, pin)
      onCreated(member)
    } catch (err) {
      setError(err.message)
      setBusy(false)
    }
  }

  return (
    <Shell title={organizer ? 'Start my chama anyway' : 'Create a chama'}>
      <p style={{ color: '#666', marginTop: 0 }}>
        {organizer
          ? 'Your chama is not on ChamaHarvest yet, so start it. You become the Organizer: you can add members and record contributions. The chama will show "Waiting for Chair to Confirm" until your real Chair claims it. Nothing is lost when they do.'
          : 'You will be the Chair of this chama. You get a Join Code to share with your members.'}
      </p>
      <form onSubmit={submit}>
        <input placeholder="Chama name" value={chamaName} onChange={(e) => setChamaName(e.target.value)} style={full} />
        <div style={{ background: '#e6f7ee', border: '1px solid #1f9d57', borderRadius: 10, padding: 12, marginBottom: 10 }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>Where should members send contributions? <span style={{ color: '#c0392b' }}>*</span></div>
          <select value={payType} onChange={(e) => setPayType(e.target.value)} style={full}>
            {PAY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
          <input placeholder={payType === 'Pochi' ? 'e.g. 0712345678' : 'e.g. Till 123456'} value={payNumber} onChange={(e) => setPayNumber(e.target.value)} style={full} />
          <input placeholder="Name on number e.g. Mary" value={payName} onChange={(e) => setPayName(e.target.value)} style={{ ...full, marginBottom: 0 }} />
        </div>
        <input type="number" min="1" placeholder="Monthly amount e.g. 500" value={amount} onChange={(e) => setAmount(e.target.value)} style={full} />
        <input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} style={full} />
        <input placeholder="Your phone e.g. 0712345678" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={full} />
        <input placeholder="Your PIN (6 numbers)" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} style={full} />
        <PrivacyNote />
        <button type="submit" disabled={busy} style={{ ...styles.button, width: '100%' }}>{busy ? 'Creating...' : organizer ? 'Start My Chama Anyway' : 'Create chama'}</button>
      </form>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      <p style={{ textAlign: 'center', marginBottom: 0 }}>
        <button onClick={onBack} style={{ background: 'none', border: 'none', color: '#2d6cdf', cursor: 'pointer', fontSize: 15 }}>← Back to log in</button>
      </p>
    </Shell>
  )
}

function JoinScreen({ onBack, onJoined, goOrganizer }) {
  const [code, setCode] = useState(INVITE.join || '')
  const [name, setName] = useState('')
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    setError('')
    const c = normCode(code)
    const ph = cleanPhone(phone)
    if (!c) return setError('Enter the Join Code, e.g. UMOJA-4821.')
    if (!/^[A-Z0-9-]+$/.test(c)) return setError('A Join Code has only letters, numbers and a dash, e.g. UMOJA-4821.')
    if (!name.trim()) return setError('Enter your name.')
    if (!ph) return setError('Enter your phone number, e.g. 0712345678.')
    if (!/^\d{6}$/.test(pin) || pin === DEFAULT_PIN) return setError(`Choose a 6-number PIN (not ${DEFAULT_PIN}).`)
    setBusy(true)
    try {
      const { member } = await callAdmin('join_chama', { code: c, name: name.trim(), phone: ph, pin, chair: INVITE.chair })
      await signInWith(ph, pin)
      notify('member_joined', member.id)
      onJoined(member)
    } catch (err) {
      setError(err.message || String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Shell title="Join a chama">
      {INVITE.chair && <p style={{ background: '#fff8e1', padding: '8px 12px', borderRadius: 8 }}>You were invited as the <b>Chair</b>. Join below and the chama becomes yours.</p>}
      <p style={{ color: '#666', marginTop: 0 }}>Type the Join Code you got from your Chair, Treasurer or Secretary, then choose your own 6-number PIN.</p>
      <form onSubmit={submit}>
        <input placeholder="Join Code e.g. UMOJA-4821" value={code} onChange={(e) => setCode(e.target.value)} style={full} />
        <input placeholder="Your name" value={name} onChange={(e) => setName(e.target.value)} style={full} />
        <input placeholder="Your phone e.g. 0712345678" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} style={full} />
        <input placeholder="Choose a PIN (6 numbers)" type="password" inputMode="numeric" maxLength={6} autoComplete="off" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} style={full} />
        <PrivacyNote />
        <button type="submit" disabled={busy} style={{ ...styles.button, width: '100%' }}>{busy ? 'Joining...' : 'Join chama'}</button>
      </form>
      {error && <p style={{ color: 'red' }}>{error}</p>}
      <p style={{ textAlign: 'center', marginBottom: 4 }}>
        <button onClick={goOrganizer} style={{ background: 'none', border: 'none', color: '#8a5a00', cursor: 'pointer', fontSize: 15 }}>No code? My chama is not here yet</button>
      </p>
      <p style={{ textAlign: 'center', margin: 0 }}>
        <button onClick={onBack} style={{ background: 'none', border: 'none', color: '#2d6cdf', cursor: 'pointer', fontSize: 15 }}>← Back to log in</button>
      </p>
    </Shell>
  )
}

// =====================================================================
//  THE CHAMA (after login)
// =====================================================================
function ChamaApp({ meId, meFallback, chamaId, onLogout }) {
  const [chama, setChama] = useState(null)
  const [members, setMembers] = useState([])
  const [payments, setPayments] = useState([])
  const [loans, setLoans] = useState([])
  const [repayments, setRepayments] = useState([])
  const [resets, setResets] = useState([])
  const [loading, setLoading] = useState(true)
  const [tab, setTab] = useState('chama')
  const [err, setErr] = useState('')
  const [busy, setBusy] = useState(false)
  const [errWhere, setErrWhere] = useState('top') // which part of the screen shows the current error
  const [showPin, setShowPin] = useState(false)
  const [statusMap, setStatusMap] = useState({}) // who has paid this month (Paid / Not Yet only, for people who cannot see others' payments)

  // forms
  const [amountInput, setAmountInput] = useState('')
  const [mWhen, setMWhen] = useState('')
  const [mPlace, setMPlace] = useState('')
  const [mType, setMType] = useState('in_person')
  const [mLink, setMLink] = useState('')
  const [mWhatsapp, setMWhatsapp] = useState('')
  const [checkMonth, setCheckMonth] = useState(thisMonth())
  const [gName, setGName] = useState('')
  const [gType, setGType] = useState('Pochi')
  const [gNumber, setGNumber] = useState('')
  const [gPayName, setGPayName] = useState('')

  const [editPayId, setEditPayId] = useState(null)
  const [payMember, setPayMember] = useState('')
  const [payAmount, setPayAmount] = useState('')
  const [payMonth, setPayMonth] = useState(thisMonth())
  const [payDate, setPayDate] = useState(todayISO())
  const [payCode, setPayCode] = useState('')

  const [reqAmount, setReqAmount] = useState('')
  const [reqReturn, setReqReturn] = useState('')
  const [apprId, setApprId] = useState(null)
  const [apprInterest, setApprInterest] = useState('')
  const [apprType, setApprType] = useState('once')
  const [repLoanId, setRepLoanId] = useState(null)
  const [repAmount, setRepAmount] = useState('')
  const [repDate, setRepDate] = useState(todayISO())
  const [repCode, setRepCode] = useState('')

  const [nName, setNName] = useState('')
const [nPhone, setNPhone] = useState('')
const [newMemberPin, setNewMemberPin] = useState(null) // PIN the app just created
const [newMemberName, setNewMemberName] = useState('')
const [newMemberPhone, setNewMemberPhone] = useState('')
  const [showHelp, setShowHelp] = useState(false) 
const [editId, setEditId] = useState(null)
  const [eName, setEName] = useState('')
  const [ePhone, setEPhone] = useState('')

  async function reload() {
    const [c, m, p, l, r] = await Promise.all([
      supabase.from('chamas').select('*').eq('id', chamaId).single(),
      supabase.from('members').select('*').eq('chama_id', chamaId).order('created_at', { ascending: true }),
      supabase.from('payments').select('*').eq('chama_id', chamaId).order('created_at', { ascending: false }),
      supabase.from('loans').select('*').eq('chama_id', chamaId).order('created_at', { ascending: false }),
      supabase.from('pin_reset_requests').select('*').eq('chama_id', chamaId).eq('status', 'pending').order('created_at', { ascending: true }),
    ])
    const bad = c.error || m.error || p.error || l.error || r.error
    if (bad) throw bad
    setChama(c.data); setMembers(m.data); setPayments(p.data); setLoans(l.data); setResets(r.data)
    const ids = l.data.map((x) => x.id)
    if (ids.length > 0) {
      const rep = await supabase.from('loan_repayments').select('*').in('loan_id', ids).order('paid_on', { ascending: true })
      if (rep.error) throw rep.error
      setRepayments(rep.data)
    } else setRepayments([])
  }

  useEffect(() => {
    reload().catch((e) => setErr(e.message)).finally(() => setLoading(false))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chamaId])

  useEffect(() => {
    if (chama) {
      setAmountInput(String(chama.monthly_amount || ''))
      setMWhen(chama.next_meeting_at ? toInputValue(chama.next_meeting_at) : '')
      setMPlace(chama.next_meeting_place || '')
      setMType(chama.meeting_type || 'in_person')
      setMLink(chama.meeting_link || '')
      setMWhatsapp(chama.meeting_whatsapp || '')
      setGName(chama.name || '')
      setGType(chama.payment_type || 'Pochi')
      setGNumber(chama.payment_number || '')
      setGPayName(chama.payment_name || '')
    }
  }, [chama])

  // run an action, show any error at the top, then refresh the data
  // act(fn) shows a failure at the top; act('where', fn) shows it next to the place that was used (see errAt)
  async function act(a, b) {
    const fn = typeof a === 'function' ? a : b
    const where = typeof a === 'function' ? 'top' : a
    setErr(''); setBusy(true)
    try { await fn(); await reload() } catch (e) { setErrWhere(where); setErr(e.message || String(e)) }
    setBusy(false)
  }
  const errAt = (where) => (err && errWhere === where
    ? <p style={{ color: 'red', background: '#ffe8e8', padding: '8px 12px', borderRadius: 8, width: '100%', boxSizing: 'border-box', margin: '8px 0 0' }}>Error: {err}</p>
    : null)

  const me = members.find((m) => m.id === meId) || meFallback
  const role = roleOf(me)
  const isChair = role === 'chairperson'
  const isOrganizer = role === 'organizer'
  const isTreasurer = role === 'treasurer' || isOrganizer // the Organizer records and confirms money until a Treasurer is chosen
  const canAdmin = isChair || isOrganizer
  const isSecretary = role === 'secretary'
  const isOfficial = OFFICIAL.includes(role)
  const canManageMembers = isSecretary || canAdmin // Secretary's job; Chairperson / Organizer can also do it so the chama never stops
  const canMeeting = canManageMembers

  // The Organizer acts as Treasurer until a real Treasurer exists
  const actingRole = isOrganizer ? 'treasurer' : role
  // The status itself records who must confirm (pending_secretary etc.)
  const canConfirmPayment = (p) => {
    const s = pstatus(p)
    if (!['pending_treasurer', 'pending_secretary', 'pending_chairperson'].includes(s)) return false
    if (p.member_id === me.id) return false // nobody confirms their own payment
    return s === 'pending_' + actingRole
  }
  // loan repayments follow the same circle as payments
  const canConfirmRepayment = (r) => {
    if (r.status !== 'pending') return false // repayments use the plain 'pending' status
    const loan = loans.find((l) => l.id === r.loan_id)
    const borrower = members.find((m) => m.id === loan?.member_id)
    if (!loan || !borrower || borrower.id === me.id) return false
    return confirmerRoleFor(borrower) === actingRole
  }

  // members cannot read each other's payments, so ask the database for Paid / Not Yet only (no amounts)
  useEffect(() => {
    if (!chama || isOfficial) return
    let cancelled = false
    supabase.rpc('month_status', { c: chamaId, m: checkMonth }).then(({ data, error }) => {
      if (cancelled || error) return
      setStatusMap(Object.fromEntries((data || []).map((r) => [r.member_id, r.is_paid])))
    })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chamaId, checkMonth, tab, payments, chama?.monthly_amount, isOfficial])

  // if I was removed from the chama, log me out
  useEffect(() => {
    if (!loading && members.length > 0 && !members.some((m) => m.id === meId)) onLogout()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [members, loading])

  if (loading || !chama) return <div style={styles.page}>{err ? <p style={{ color: 'red' }}>Error: {err}</p> : <p>Loading...</p>}</div>

  const nameOf = (id) => members.find((m) => m.id === id)?.full_name || 'Unknown member'
  const mine = (memberId) => isOfficial || memberId === me.id
  const monthlyAmount = chama.monthly_amount || 0
  const isBroken = chama.status === 'broken' || chama.is_broken === true
const zoomUrl = meetingType(chama) !== 'in_person' ? safeLink(chama.meeting_link) : null
const waUrl = meetingType(chama) !== 'in_person' ? safeWhatsApp(chama.meeting_whatsapp) : null

  // loan approval rule: nobody approves their own loan. Chairperson approves; if the borrower IS the Chairperson, the Treasurer does.
  const approverRoleFor = (loan) => (roleOf(members.find((m) => m.id === loan.member_id)) === 'chairperson' ? 'treasurer' : 'chairperson')
  const canApproveLoan = (loan) => loan.member_id !== me.id && role === approverRoleFor(loan)

  const confirmedReps = (loanId) => repayments.filter((r) => r.loan_id === loanId && pstatus(r) === 'confirmed')
  const infoOf = (l) => loanInfo(l, confirmedReps(l.id))
  const approvedLoans = loans.filter((l) => !l.status || l.status === 'approved')
  const requestedLoans = loans.filter((l) => l.status === 'requested' || l.status === 'declined')

  // ---------- chama tab actions ----------
  const saveMonthly = () => act('monthly', async () => {
    if (!canAdmin) fail('Only the Chairperson or Organizer can change the monthly amount.')
    const v = Number(amountInput)
    if (!Number.isInteger(v) || v <= 0) fail('Enter a whole number above 0, e.g. 500.')
    const { error } = await supabase.from('chamas').update({ monthly_amount: v }).eq('id', chamaId)
    if (error) throw error
  })
  const saveMeeting = () => act('meeting', async () => {
  if (!canMeeting) fail('Only the Secretary, Chairperson or Organizer can change the meeting.')
  if (!mWhen) fail('Pick the meeting date and time.')
  if (mType !== 'online' && !mPlace.trim()) fail('Enter the meeting location.')
  if (mType !== 'in_person') {
    if (!safeZoom(mLink)) fail('Paste the Zoom link. It must start with https:// and be a zoom.us link.')
    if (mWhatsapp.trim() && !safeWhatsApp(mWhatsapp)) fail('The WhatsApp link must start with https:// and be a chat.whatsapp.com or wa.me link.')
  }
  const { error } = await supabase.from('chamas').update({
    next_meeting_at: new Date(mWhen).toISOString(),
    meeting_type: mType,
    next_meeting_place: mType === 'online' ? null : mPlace.trim(),
    meeting_link: mType === 'in_person' ? null : mLink.trim(),
    meeting_whatsapp: mType === 'in_person' || !mWhatsapp.trim() ? null : mWhatsapp.trim(),
  }).eq('id', chamaId)
  if (error) throw error
})
  const createJoinCode = () => act('joincode', async () => {
    if (!canAdmin) fail('Only the Chairperson or Organizer can create the Join Code.')
    for (let i = 0; i < 6; i++) {
      const code = makeJoinCode(chama.name)
      const taken = await supabase.from('chamas').select('id').ilike('join_code', code).limit(1)
      if (taken.error) throw taken.error
      if (taken.data.length) continue
      const { error } = await supabase.from('chamas').update({ join_code: code }).eq('id', chamaId)
      if (error) throw error
      return
    }
    fail('Could not make a join code. Please try again.')
  })
  const saveGroup = () => act('group', async () => {
    if (!canAdmin) fail('Only the Chairperson or Organizer can edit the group.')
    if (!gName.trim()) fail('Enter the chama name.')
    const pay = checkPayDetails(gType, gNumber, gPayName)
    if (pay.error) fail(pay.error)
    const { error } = await supabase.from('chamas').update({ name: gName.trim(), payment_type: gType, payment_number: pay.number, payment_name: pay.name }).eq('id', chamaId)
    if (error) throw error
  })
  const approveReset = (r) => act('resets', async () => {
    if (!isOfficial) fail('Only an official can approve PIN resets.')
    if (r.member_id === me.id) fail('Ask another official to approve your own request.')
    const res = await callAdmin('approve_reset', { requestId: r.id })
    alert(`${res.name}'s PIN is now ${DEFAULT_PIN}. Tell them to log in and choose a new PIN.`)
  })
  const declineReset = (r) => act('resets', async () => {
    if (!isOfficial) fail('Only an official can decline PIN resets.')
    const { error } = await supabase.from('pin_reset_requests').update({ status: 'rejected', handled_by: me.id, handled_at: new Date().toISOString() }).eq('id', r.id)
    if (error) throw error
  })
  const deleteChama = () => act('danger', async () => {
    if (!isChair) fail('Only the Chairperson can delete the chama.')
    if (window.prompt(`This ERASES "${chama.name}" with all members, payments and loans.\n\nType DELETE to confirm.`) !== 'DELETE') return
    await callAdmin('delete_chama', { chamaId })
    onLogout()
  })

  // ---------- payments ----------
  const resetPayForm = () => { setEditPayId(null); setPayMember(''); setPayAmount(''); setPayCode(''); setPayMonth(thisMonth()); setPayDate(todayISO()) }
  const startEditPayment = (p) => {
    if (p.member_id === me.id) { setErrWhere('pay-list'); setErr('You cannot edit your own payment.'); return }
    setEditPayId(p.id); setPayMember(p.member_id); setPayAmount(String(p.amount)); setPayMonth(p.month || thisMonth())
    setPayDate(p.paid_on || String(p.created_at).slice(0, 10)); setPayCode(p.mpesa_code || ''); setErr('')
    try { window.scrollTo({ top: 0, behavior: 'smooth' }) } catch {}
  }
  const submitPayment = () => act('pay-form', async () => {
    const memberId = isTreasurer ? payMember : me.id
    const amount = Number(payAmount)
    const code = payCode.trim().toUpperCase()
    if (!memberId) fail('Pick the member who paid.')
    if (!Number.isInteger(amount) || amount <= 0) fail('Enter a valid amount, e.g. 500.')
    if (!payMonth) fail('Pick the month this payment is for.')
    if (!payDate) fail('Pick the date you paid.')
    if (!/^[A-Z0-9]{10}$/.test(code)) fail('M-Pesa code must be exactly 10 letters/numbers, e.g. QK12345678.')
    if (payments.some((p) => pstatus(p) !== 'rejected' && p.mpesa_code === code && p.id !== editPayId) ||
        repayments.some((r) => pstatus(r) !== 'rejected' && r.mpesa_code === code)) fail('This M-Pesa code was already used for another payment.')
    const row = { member_id: memberId, amount, month: payMonth, paid_on: payDate, mpesa_code: code }
    let result
    if (editPayId) {
      if (!isTreasurer) fail('Only the Treasurer can edit payments.')
      const original = payments.find((p) => p.id === editPayId)
      if (!original) fail('Payment not found.')
      if (original.member_id === me.id) fail('You cannot edit your own payment.')
      if (memberId === me.id) fail('You cannot change a payment to be your own.')
      result = await supabase.from('payments').update(row).eq('id', editPayId)
    } else {
      // Recorded by the Treasurer for ANOTHER member -> that member must say Yes/No first (pending_member).
      // Otherwise it waits for whoever confirms this payer (Treasurer / Secretary / Chairperson).
      const payer = members.find((m) => m.id === memberId) || me
      const confirmer = confirmerRoleFor(payer)
      const status = isTreasurer && memberId !== me.id ? 'pending_member' : 'pending_' + confirmer
      result = await supabase.from('payments').insert({
        ...row, chama_id: chamaId, type: 'contribution', status, confirmed_by: null,
      }).select().single()
    }
    if (result.error) throw result.error
    resetPayForm()
  })
  // the member the payment is for answers Yes (-> waits for the right official) or No (-> rejected)
  const memberConfirmPayment = (p, yes) => act('pay-yesno', async () => {
    if (p.member_id !== me.id) fail('Only the member this payment is for can answer.')
    if (p.status !== 'pending_member') fail('This payment is no longer waiting for you.')
    if (!yes && !window.confirm('Are you sure you did NOT make this payment? It will be rejected.')) return
    const payer = members.find((m) => m.id === p.member_id) || me
    const next = 'pending_' + confirmerRoleFor(payer)
    const { error } = await supabase.from('payments').update({ status: yes ? next : 'rejected' }).eq('id', p.id)
    if (error) throw error
  })
  const confirmPayment = (p) => act('pay-pending', async () => {
    if (p.member_id === me.id) fail('You cannot confirm your own payment.')
    if (!canConfirmPayment(p)) fail(`Only the ${confirmerLabelFor(p) || 'right official'} can confirm this payment.`)
    const { error } = await supabase.from('payments').update({ status: 'confirmed', confirmed_by: me.id }).eq('id', p.id)
    if (error) throw error
    notify('payment_confirmed', p.id)
  })
  const rejectPayment = (p) => act('pay-pending', async () => {
    if (!canConfirmPayment(p)) fail('You cannot reject this payment.')
    if (!window.confirm(`Reject ${nameOf(p.member_id)}'s payment ${p.mpesa_code || ''}? Use this when the code does not match an M-Pesa message.`)) return
    const { error } = await supabase.from('payments').update({ status: 'rejected', confirmed_by: me.id }).eq('id', p.id)
    if (error) throw error
  })
  const deletePayment = (p) => act('pay-list', async () => {
    if (!isChair) fail('Only the Chairperson can delete payments.')
    if (!isBroken) fail('Payments can only be deleted after the chama is broken.')
    if (!window.confirm(`Delete ${nameOf(p.member_id)}'s payment of ${kes(p.amount)} (${p.mpesa_code || 'no code'})?`)) return
    const { error } = await supabase.from('payments').delete().eq('id', p.id)
    if (error) throw error
  })

  // ---------- loans ----------
  const requestLoan = () => act('loan-request', async () => {
    const amount = Number(reqAmount)
    if (!Number.isInteger(amount) || amount <= 0) fail('Enter the amount you want to borrow, e.g. 5000.')
    if (reqReturn && reqReturn < todayISO()) fail('The return date cannot be in the past.')
    const { error } = await supabase.from('loans').insert({
      chama_id: chamaId, member_id: me.id, amount, interest_percent: 0, interest_type: 'once',
      loan_date: todayISO(), return_date: reqReturn || null, status: 'requested',
    })
    if (error) throw error
    setReqAmount(''); setReqReturn('')
  })
  const approveLoan = (l) => act('loan-requests', async () => {
    if (!canApproveLoan(l)) fail(l.member_id === me.id ? 'You cannot approve your own loan.' : `Only the ${roleLabel(approverRoleFor(l))} can approve this loan.`)
    const interest = apprInterest === '' ? 0 : Number(apprInterest)
    if (isNaN(interest) || interest < 0 || interest > 100) fail('Interest must be a percent between 0 and 100 (leave empty for none).')
    const { error } = await supabase.from('loans').update({
      status: 'approved', interest_percent: interest, interest_type: apprType, loan_date: todayISO(), approved_by: me.id,
    }).eq('id', l.id)
    if (error) throw error
    notify('loan_approved', l.id)
    setApprId(null); setApprInterest(''); setApprType('once')
  })
  const declineLoan = (l) => act('loan-requests', async () => {
    if (!canApproveLoan(l)) fail('You cannot decline this loan.')
    const { error } = await supabase.from('loans').update({ status: 'declined', approved_by: me.id }).eq('id', l.id)
    if (error) throw error
  })
  const cancelRequest = (l) => act('loan-requests', async () => {
    if (l.member_id !== me.id) fail('You can only cancel your own request.')
    const { error } = await supabase.from('loans').delete().eq('id', l.id)
    if (error) throw error
  })
  const deleteLoan = (l) => act('repay-' + l.id, async () => {
    if (!isChair || !isBroken) fail('Only the Chairperson can delete this, after the chama is marked broken.')
    if (!window.confirm(`Delete ${nameOf(l.member_id)}'s loan of ${kes(l.amount)} and its repayments?`)) return
    const { error } = await supabase.from('loans').delete().eq('id', l.id)
    if (error) throw error
  })
  const openRepay = (l) => { setRepLoanId(l.id); setRepAmount(''); setRepDate(todayISO()); setRepCode(''); setErr('') }
  const addRepayment = (l) => act('repay-' + l.id, async () => {
    const amount = Number(repAmount)
    const code = repCode.trim().toUpperCase()
    const balance = infoOf(l).balance
    if (!Number.isInteger(amount) || amount <= 0) fail('Enter a valid amount, e.g. 1000.')
    if (amount > balance) fail(`That is more than the balance (${kes(balance)}).`)
    if (!repDate) fail('Pick the date of the repayment.')
    if (!/^[A-Z0-9]{10}$/.test(code)) fail('M-Pesa code must be exactly 10 letters/numbers, e.g. QK12345678.')
    if (repayments.some((r) => pstatus(r) !== 'rejected' && r.mpesa_code === code) ||
        payments.some((p) => pstatus(p) !== 'rejected' && p.mpesa_code === code)) fail('This M-Pesa code was already used for another payment.')
    if (!isTreasurer && l.member_id !== me.id) fail('You can only repay your own loan.')
    // The Treasurer's entry counts as confirmed only for loans she is allowed to confirm (members' and the Chair's).
    // Her own loan, and the Secretary's loan, wait for the Secretary / Chairperson.
    const borrower = members.find((m) => m.id === l.member_id)
    const selfConfirm = isTreasurer && l.member_id !== me.id && confirmerRoleFor(borrower) === 'treasurer'
    const { error } = await supabase.from('loan_repayments').insert({
      loan_id: l.id, amount, mpesa_code: code, paid_on: repDate,
      status: selfConfirm ? 'confirmed' : 'pending', confirmed_by: selfConfirm ? me.id : null,
    })
    if (error) throw error
    setRepLoanId(null)
  })
  const confirmRepayment = (r) => act('repay-' + r.loan_id, async () => {
    if (!canConfirmRepayment(r)) fail('You cannot decide this repayment.')
    const { error } = await supabase.from('loan_repayments').update({ status: 'confirmed', confirmed_by: me.id }).eq('id', r.id)
    if (error) throw error
  })
  const rejectRepayment = (r) => act('repay-' + r.loan_id, async () => {
    if (!canConfirmRepayment(r)) fail('You cannot decide this repayment.')
    if (!window.confirm(`Reject this repayment ${r.mpesa_code || ''}?`)) return
    const { error } = await supabase.from('loan_repayments').update({ status: 'rejected', confirmed_by: me.id }).eq('id', r.id)
    if (error) throw error
  })
  const deleteRepayment = (r) => act('repay-' + r.loan_id, async () => {
    if (!isChair || !isBroken) fail('Only the Chairperson can delete this, after the chama is marked broken.')
    if (!window.confirm(`Delete this repayment of ${kes(r.amount)}?`)) return
    const { error } = await supabase.from('loan_repayments').delete().eq('id', r.id)
    if (error) throw error
  })

  // ---------- members ----------
  const makeAutoPin = () => {
  // Random 6 numbers, never 111111, never 000000
  let pin = ''
  do {
    pin = String(Math.floor(100000 + Math.random() * 900000))
  } while (pin === DEFAULT_PIN || pin === '000000')
  return pin
}

const addMember = () => act('member-add', async () => {
  if (!canManageMembers) fail('Only the Secretary or Chairperson can add members.')
  const ph = cleanPhone(nPhone)
  if (!nName.trim()) fail('Enter the name.')
  if (!ph) fail('Enter a valid phone number, e.g. 0712345678.')
  if (members.some((m) => m.phone === ph)) fail('A member with this phone number already exists.')

  // APP creates the PIN - Chair does NOT choose it
  const autoPin = makeAutoPin()
  const res = await callAdmin('add_member', { chamaId, name: nName.trim(), phone: ph, pin: autoPin })
  if (res.member?.id) notify('member_joined', res.member.id)

  if (res.existing) {
    alert('This person already has an account, so they log in with their existing PIN.')
    setNName(''); setNPhone('')
  } else {
    // Save it to show on screen - do NOT clear it yet
    setNewMemberName(nName.trim())
    setNewMemberPhone(ph)
    setNewMemberPin(autoPin)
    setNName(''); setNPhone('')
  }
})

  const startEdit = (m) => { setEditId(m.id); setEName(m.full_name); setEPhone(m.phone); setErr('') }
  const saveEdit = (m) => act('member-edit-' + m.id, async () => {
    if (!canManageMembers) fail('Only the Secretary or Chairperson can edit members.')
    const ph = cleanPhone(ePhone)
    if (!eName.trim()) fail('Enter the name.')
    if (!ph) fail('Enter a valid phone number, e.g. 0712345678.')
    if (ph !== m.phone) fail('Phone numbers cannot be changed yet. If a number is wrong, delete the member and add them again.')
    const { error } = await supabase.from('members').update({ full_name: eName.trim() }).eq('id', m.id)
    if (error) throw error
    setEditId(null)
  })
  const deleteMember = (m) => act('members-list', async () => {
    if (!canManageMembers) fail('Only the Secretary or Chairperson can delete members.')
    if (m.id === me.id) fail('You cannot delete yourself.')
    if (roleOf(m) !== 'member') fail(`${m.full_name} is the ${roleLabel(roleOf(m))}. The Chairperson must change their role first.`)
    if (!window.confirm(`Are you sure you want to delete ${m.full_name}?`)) return
    const { error } = await supabase.from('members').delete().eq('id', m.id)
    if (error) {
      throw new Error(error.message.includes('payments') ? `Cannot delete ${m.full_name} because they have payments recorded.`
        : error.message.includes('loans') ? `Cannot delete ${m.full_name} because they have loans recorded.` : error.message)
    }
  })
  const changeRole = (m, newRole) => act('members-list', async () => {
    if (!isChair) fail('Only the Chairperson can change roles.')
    if (newRole === roleOf(m)) return
    if (m.id === me.id) fail('To hand over the chair, open the other member and set THEIR role to Chairperson.')
    if (newRole === 'chairperson') {
      if (!window.confirm(`Make ${m.full_name} the new Chairperson? You will become a normal Member.`)) return
      const a = await supabase.from('members').update({ role: 'chairperson' }).eq('id', m.id)
      if (a.error) throw a.error
      const b = await supabase.from('members').update({ role: 'member' }).eq('id', me.id)
      if (b.error) throw b.error
      return
    }
    const holder = newRole !== 'member' && members.find((x) => roleOf(x) === newRole && x.id !== m.id)
    if (holder) fail(`${holder.full_name} is already the ${roleLabel(newRole)}. Change their role first.`)
    const { error } = await supabase.from('members').update({ role: newRole }).eq('id', m.id)
    if (error) throw error
  })

  // ---------- derived ----------
  const visiblePayments = payments.filter((p) => mine(p.member_id))
  const pendingPayments = visiblePayments.filter((p) => ['pending_treasurer', 'pending_secretary', 'pending_chairperson'].includes(pstatus(p)))
  const toConfirmByMe = payments.filter((p) => pstatus(p) === 'pending_member' && p.member_id === me.id) // Yes / No box
  const waitingForMember = visiblePayments.filter((p) => pstatus(p) === 'pending_member' && p.member_id !== me.id)
  const rejectedPayments = visiblePayments.filter((p) => pstatus(p) === 'rejected')
  const confirmedPayments = visiblePayments.filter((p) => pstatus(p) === 'confirmed')
  const groups = {}
  confirmedPayments.forEach((p) => { (groups[p.month || ''] = groups[p.month || ''] || []).push(p) })
  const monthKeys = Object.keys(groups).sort((a, b) => b.localeCompare(a))
  const monthOptions = Array.from(new Set([...recentMonths(), ...monthKeys.filter(Boolean)])).sort((a, b) => b.localeCompare(a))

  // everyone sees everyone's Paid / Not Yet; only officials also see part-payment amounts
  const statusList = members.map((m) => {
    if (!isOfficial) return { member: m, paid: 0, isPaid: !!statusMap[m.id] }
    const paid = payments.filter((p) => p.member_id === m.id && p.month === checkMonth && pstatus(p) === 'confirmed').reduce((s, p) => s + p.amount, 0)
    return { member: m, paid, isPaid: monthlyAmount > 0 && paid >= monthlyAmount }
  })
  const paidCount = statusList.filter((x) => x.isPaid).length

  const owingList = members
    .map((m) => {
      const infos = approvedLoans.filter((l) => l.member_id === m.id).map(infoOf)
      return { member: m, owed: infos.reduce((s, i) => s + i.owed, 0), repaid: infos.reduce((s, i) => s + i.repaid, 0), balance: infos.reduce((s, i) => s + i.balance, 0) }
    })
    .filter((x) => x.balance > 0)
  const totalLoansOut = owingList.reduce((s, x) => s + x.balance, 0)

  const othersResets = resets.filter((r) => r.member_id !== me.id)
  const badge = {
    chama: isOfficial ? othersResets.length : 0,
    payments: payments.filter(canConfirmPayment).length + toConfirmByMe.length,
    loans: loans.filter((l) => l.status === 'requested' && canApproveLoan(l)).length + repayments.filter(canConfirmRepayment).length,
  }
  const tabs = [
    { id: 'chama', label: 'Chama', badge: badge.chama },
    { id: 'payments', label: 'Payments', badge: badge.payments },
    { id: 'loans', label: 'Loans', badge: badge.loans },
    ...(isOfficial ? [{ id: 'members', label: 'Members', badge: 0 }] : []),
  ]
  const pill = (bg, color, text) => (
    <span style={{ padding: '4px 12px', borderRadius: 20, fontSize: 12, fontWeight: 700, background: bg, color, whiteSpace: 'nowrap' }}>{text}</span>
  )

  // =====================================================================
  return (
    <div style={styles.page}>
      {/* header */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <div>
          <h2 style={{ margin: 0 }}>{chama.name}</h2>
          <div style={{ fontSize: 13, color: '#666' }}>
            {me.full_name} • {pill('#fff3d6', '#8a5a00', roleLabel(role))}
          </div>
        </div>
        <span style={{ display: 'flex', gap: 6 }}>
          <button onClick={() => setShowPin((v) => !v)} style={{ ...styles.small, background: '#2d6cdf', padding: '8px 14px' }}>Change PIN</button>
          <button onClick={onLogout} style={{ ...styles.small, background: '#666', padding: '8px 14px' }}>Log out</button>
        </span>
      </div>

      {chama.chair_confirmed === false && (
        <div style={{ background: '#fff3d6', border: '2px solid #e0a800', borderRadius: 12, padding: '10px 14px', marginTop: 14 }}>
          <b>⏳ Waiting for Chair to Confirm</b>
          <div style={{ fontSize: 13, color: '#6b4a00' }}>
            {isOrganizer ? 'You are the Organizer. Invite your Chair below. Everything you record stays when they claim the chama.' : 'This chama was started by an Organizer. Loans wait for the Chair to approve them.'}
          </div>
        </div>
      )}

      {showPin && <ChangeMyPin phone={me.phone} onClose={() => setShowPin(false)} />}

      {/* where to send money: always visible, on every tab */}
      <PayBox chama={chama} onFix={canAdmin ? () => { setTab('chama'); setErr('') } : null} />

      {/* tabs */}
      <div style={{ display: 'flex', gap: 6, margin: '16px 0', overflowX: 'auto' }}>
        {tabs.map((t) => (
          <button key={t.id} onClick={() => { setTab(t.id); setErr('') }}
            style={{ ...styles.small, padding: '9px 16px', background: tab === t.id ? '#11998e' : '#eee', color: tab === t.id ? 'white' : '#333', whiteSpace: 'nowrap' }}>
            {t.label}{t.badge > 0 && <span style={{ marginLeft: 6, background: '#c0392b', color: 'white', borderRadius: 10, padding: '1px 7px', fontSize: 12 }}>{t.badge}</span>}
          </button>
        ))}
      </div>

      {errAt('top')}

      {/* ============================ CHAMA TAB ============================ */}
      {tab === 'chama' && (
        <>
          {chama.chair_confirmed === false && !isOrganizer && <><ClaimChair chama={chama} me={me} onClaimed={reload} setErr={(m) => { setErrWhere('claim'); setErr(m) }} />{errAt('claim')}</>}
          {canManageMembers && (chama.join_code
            ? <InvitePanel chama={chama} canChairInvite={isOrganizer && chama.chair_confirmed === false} />
            : canAdmin && <div style={styles.card}><b>No Join Code yet.</b> <button onClick={createJoinCode} disabled={busy} style={styles.button}>Create Join Code</button>{errAt('joincode')}</div>)}
      {/* meeting */}
<div style={{ ...styles.card, background: '#f3f0ff', border: '1px solid #ddd6fb' }}>
  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
    <div style={{ fontWeight: 700 }}>📅 Next meeting: {chama.next_meeting_at ? fmtWhen(chama.next_meeting_at) : 'not set yet'}</div>
    {chama.next_meeting_at && pill('#e7e0ff', '#4b2fb5', meetingTypeLabel(meetingType(chama)))}
  </div>
  {chama.next_meeting_at && meetingType(chama) !== 'online' && chama.next_meeting_place && (
    <div style={{ marginTop: 6 }}>📍 {chama.next_meeting_place}</div>
  )}
  {chama.next_meeting_at && (zoomUrl || waUrl) && (
    <div style={{ marginTop: 10 }}>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        {zoomUrl && (
          <a href={zoomUrl.href} target="_blank" rel="noopener noreferrer"
            style={{ ...styles.button, display: 'inline-block', textDecoration: 'none', background: '#2d6cdf' }}>
            🎥 {isZoom(zoomUrl) ? 'Join on Zoom' : 'Join online'}
          </a>
        )}
        {waUrl && (
          <a href={waUrl.href} target="_blank" rel="noopener noreferrer"
            style={{ ...styles.button, display: 'inline-block', textDecoration: 'none', background: '#25a244' }}>
            💬 Join on WhatsApp
          </a>
        )}
      </div>
      {meetingType(chama) === 'both' && (
        <div style={{ fontSize: 12, color: '#666', marginTop: 6 }}>Hybrid meeting: come in person, or join online from anywhere.</div>
      )}
    </div>
  )}

  {chama.next_meeting_at && (
  <div style={{ marginTop: 10 }}>
    <button
      onClick={() => {
        const text = `📢 ChamaHarvest Meeting\n📅 ${chama.next_meeting_at}\n📍 ${meetingTypeLabel(meetingType(chama))} - ${chama.next_meeting_place || ''}\n${zoomUrl ? `🔗 Join: ${zoomUrl.href}\n` : ''}Open ChamaHarvest to confirm attendance`;
        window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
      }}
      style={{ ...styles.button, background: '#25D366' }}
    >
      📣 Notify Members on WhatsApp
    </button>
  </div>
)}

  {canMeeting && (
    <div style={{ marginTop: 12, paddingTop: 12, borderTop: '1px solid #ddd6fb' }}>
      <div style={{ fontWeight: 600, marginBottom: 8 }}>Set the meeting</div>
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
        <input type="datetime-local" value={mWhen} onChange={(e) => setMWhen(e.target.value)} style={styles.input} />
        <select value={mType} onChange={(e) => setMType(e.target.value)} style={styles.input}>
          {MEETING_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        {mType !== 'online' && (
          <input placeholder="Location e.g. Mary's house, Rongai" value={mPlace} onChange={(e) => setMPlace(e.target.value)} style={styles.input} />
        )}
        {mType !== 'in_person' && (
          <input placeholder="Zoom link (https://zoom.us/j/...)" inputMode="url" value={mLink} onChange={(e) => setMLink(e.target.value)} style={styles.input} />
        )}
        {mType !== 'in_person' && (
          <input placeholder="WhatsApp group link (https://chat.whatsapp.com/...)" inputMode="url" value={mWhatsapp} onChange={(e) => setMWhatsapp(e.target.value)} style={styles.input} />
        )}
        <button onClick={saveMeeting} disabled={busy} style={styles.button}>Save meeting</button>
        {errAt('meeting')}
      </div>
    </div>
  )}
</div>

          {/* edit group (Chairperson / Organizer) */}
          {canAdmin && (
            <div style={styles.card}>
              <div style={{ fontWeight: 700 }}>Edit group</div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <input placeholder="Chama name" value={gName} onChange={(e) => setGName(e.target.value)} style={styles.input} />
                <select value={gType} onChange={(e) => setGType(e.target.value)} style={styles.input}>
                  {PAY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
                </select>
                <input placeholder={gType === 'Pochi' ? 'e.g. 0712345678' : 'e.g. 123456'} value={gNumber} onChange={(e) => setGNumber(e.target.value)} style={styles.input} />
                <input placeholder="Name on number" value={gPayName} onChange={(e) => setGPayName(e.target.value)} style={styles.input} />
                <button onClick={saveGroup} disabled={busy} style={styles.button}>Save group</button>
                {errAt('group')}
              </div>
            </div>
          )}

          {/* monthly amount */}
          <div style={styles.card}>
            <div style={{ fontWeight: 700 }}>Monthly contribution: {monthlyAmount > 0 ? kes(monthlyAmount) : 'not set'}</div>
            {canAdmin && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
                <input type="number" min="1" value={amountInput} onChange={(e) => setAmountInput(e.target.value)} style={styles.input} />
                <button onClick={saveMonthly} disabled={busy} style={styles.button}>Save amount</button>
                {errAt('monthly')}
              </div>
            )}
          </div>

          {/* PIN reset requests — any official can handle */}
          {isOfficial && (
            <div style={{ marginBottom: 20 }}>
              <h3 style={{ marginBottom: 8 }}>PIN reset requests {resets.length > 0 && `(${resets.length})`}</h3>
              {resets.length === 0 && <p style={{ color: '#888' }}>No PIN reset requests.</p>}
              {resets.length > 0 && (
                <div style={styles.box}>
                  {resets.map((r) => (
                    <div key={r.id} style={styles.row}>
                      <span>
                        <b>{nameOf(r.member_id)}</b> <span style={{ color: '#666' }}>{r.phone}</span>
                        <div style={{ fontSize: 12, color: '#888' }}>asked {fmtDate(r.created_at)}</div>
                      </span>
                      {r.member_id === me.id ? (
                        <span style={{ fontSize: 12, color: '#888' }}>Another official must approve</span>
                      ) : (
                        <span style={{ display: 'flex', gap: 6 }}>
                          <button onClick={() => approveReset(r)} disabled={busy} style={ok}>Approve</button>
                          <button onClick={() => declineReset(r)} disabled={busy} style={del}>Decline</button>
                        </span>
                      )}
                    </div>
                  ))}
                </div>
              )}
              {errAt('resets')}
              <p style={{ fontSize: 12, color: '#888', marginTop: -8 }}>Approving sets the member's PIN to {DEFAULT_PIN}. They must choose a new PIN when they log in.</p>
            </div>
          )}

          {/* who hasn't paid */}
          <div style={{ marginBottom: 20 }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <h3 style={{ margin: 0 }}>Who has paid</h3>
              <select value={checkMonth} onChange={(e) => setCheckMonth(e.target.value)} style={{ ...styles.input, flex: 'none' }}>
                {monthOptions.map((k) => <option key={k} value={k}>{monthLabel(k)}</option>)}
              </select>
            </div>
            {monthlyAmount <= 0 && <p style={{ color: '#8a5a00', background: '#fff3d6', padding: '10px 12px', borderRadius: 8 }}>The monthly amount is not set yet.</p>}
            {monthlyAmount > 0 && members.length > 0 && <div style={{ fontSize: 13, color: '#555', marginBottom: 6 }}>{paidCount} of {members.length} paid for {monthLabel(checkMonth)}</div>}
            <div style={styles.box}>
              {statusList.map(({ member, paid, isPaid }) => (
                <div key={member.id} style={{ ...styles.row, padding: '9px 14px' }}>
                  <span style={{ fontWeight: 600 }}>{member.full_name}</span>
                  <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {monthlyAmount > 0 && !isPaid && paid > 0 && <span style={{ fontSize: 12, color: '#888' }}>{kes(paid)} of {monthlyAmount.toLocaleString()}</span>}
                    {monthlyAmount > 0 ? pill(isPaid ? '#e8f8f0' : '#ffe8e8', isPaid ? '#0f7a5a' : '#c0392b', isPaid ? 'Paid ✓' : 'Not Yet') : '—'}
                  </span>
                </div>
              ))}
            </div>
            <p style={{ fontSize: 12, color: '#888', marginTop: -8 }}>Only confirmed payments count as paid.</p>
          </div>

          {isChair && (
            <div style={{ border: '2px solid #ffd0d0', borderRadius: 10, padding: 14 }}>
              <b style={{ color: '#c0392b' }}>Danger zone</b>
              <div style={{ marginTop: 8 }}><button onClick={deleteChama} disabled={busy} style={del}>Delete this chama</button></div>
              {errAt('danger')}
            </div>
          )}
        </>
      )}

      {/* ============================ PAYMENTS TAB ============================ */}
      {tab === 'payments' && (
        <>
          {/* Yes / No box: the Treasurer recorded a payment for ME */}
          {toConfirmByMe.length > 0 && (
            <div style={{ border: '2px solid #2d6cdf', background: '#eef5ff', borderRadius: 12, padding: 14, marginBottom: 18 }}>
              <b>Please confirm ({toConfirmByMe.length})</b>
              {toConfirmByMe.map((p) => (
                <div key={p.id} style={{ marginTop: 10, paddingTop: 10, borderTop: '1px solid #c9dcf7' }}>
                  <div>The Treasurer recorded <b>{kes(p.amount)}</b> as paid by you for <b>{monthLabel(p.month)}</b>.</div>
                  <div style={{ fontSize: 12, color: '#555', margin: '4px 0 8px' }}>M-Pesa code {p.mpesa_code} • paid {fmtDate(p.paid_on || p.created_at)}</div>
                  {errAt('pay-yesno')}
                  <div style={{ fontWeight: 600, marginBottom: 6 }}>Did you make this payment?</div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => memberConfirmPayment(p, true)} disabled={busy} style={ok}>Yes, I paid</button>
                    <button onClick={() => memberConfirmPayment(p, false)} disabled={busy} style={del}>No</button>
                  </div>
                </div>
              ))}
            </div>
          )}
          <h3>{editPayId ? 'Edit contribution' : isTreasurer ? 'Record monthly contribution' : 'I paid my monthly contribution'}</h3>
          <p style={{ fontSize: 13, color: '#8a5a00', background: '#fff3d6', padding: '8px 12px', borderRadius: 8, marginTop: 0 }}>
            This is for the monthly contribution only. To pay back a loan, go to the Loans tab.
          </p>
          
          {!isTreasurer && <p style={{ color: '#666', marginTop: 0 }}>Enter the M-Pesa code from your message. The right official will check it and confirm.</p>}
          <form onSubmit={(e) => { e.preventDefault(); submitPayment() }}
            style={{ display: 'flex', gap: 8, flexWrap: 'wrap', padding: editPayId ? 12 : 0, border: editPayId ? '2px solid #2d6cdf' : 'none', borderRadius: 10 }}>
            {isTreasurer && (
              <select value={payMember} onChange={(e) => setPayMember(e.target.value)} style={styles.input}>
                <option value="">Who paid?</option>
                {members.map((m) => <option key={m.id} value={m.id}>{m.full_name}</option>)}
              </select>
            )}
            <input type="number" min="1" placeholder={monthlyAmount ? `Amount e.g. ${monthlyAmount}` : 'Amount (KES)'} value={payAmount} onChange={(e) => setPayAmount(e.target.value)} style={styles.input} />
            <label style={{ flex: 1, minWidth: 140, fontSize: 12, color: '#666' }}>For month
              <input type="month" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <label style={{ flex: 1, minWidth: 140, fontSize: 12, color: '#666' }}>Date paid
              <input type="date" value={payDate} onChange={(e) => setPayDate(e.target.value)} style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <input placeholder="M-Pesa code e.g. QK12345678" maxLength={10} value={payCode}
              onChange={(e) => setPayCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} style={styles.input} />
            <button type="submit" disabled={busy} style={styles.button}>{editPayId ? 'Save changes' : isTreasurer ? 'Record contribution' : 'Submit contribution'}</button>
            {editPayId && <button type="button" onClick={resetPayForm} style={styles.grey}>Cancel</button>}
            {errAt('pay-form')}
          </form>

          {/* recorded by the Treasurer, waiting for the member to say Yes / No */}
          {waitingForMember.length > 0 && (
            <>
              <h3 style={{ marginTop: 24 }}>Waiting for the member to confirm ({waitingForMember.length})</h3>
              <div style={{ ...styles.box, border: '1px solid #c9dcf7' }}>
                {waitingForMember.map((p) => (
                  <div key={p.id} style={{ ...styles.row, background: '#f4f8ff' }}>
                    <span>
                      <b>{nameOf(p.member_id)}</b> — {kes(p.amount)}
                      <div style={{ fontSize: 12, color: '#2d6cdf' }}>WAITING FOR {nameOf(p.member_id).toUpperCase()} • {p.mpesa_code} • {monthLabel(p.month)}</div>
                    </span>
                    {isChair && isBroken && <button onClick={() => deletePayment(p)} style={del}>Delete</button>}
                  </div>
                ))}
              </div>
            </>
          )}

          {/* waiting for confirmation (Treasurer / Secretary / Chairperson, depending on the payer) */}
          {pendingPayments.length > 0 && (
            <>
              <h3 style={{ marginTop: 24 }}>Waiting for confirmation ({pendingPayments.length})</h3>
              {errAt('pay-pending')}
              <div style={{ ...styles.box, border: '1px solid #f3dfa2' }}>
                {pendingPayments.map((p) => (
                  <div key={p.id} style={{ ...styles.row, background: '#fff9e8' }}>
                    <span>
                      <b>{nameOf(p.member_id)}</b> — {kes(p.amount)}
                      <div style={{ fontSize: 12, color: '#8a5a00' }}>
                        WAITING FOR {confirmerLabelFor(p).toUpperCase()} • {p.mpesa_code} • {monthLabel(p.month)} • paid {fmtDate(p.paid_on || p.created_at)}
                      </div>
                    </span>
                    {canConfirmPayment(p) && (
                      <span style={{ display: 'flex', gap: 6 }}>
                        <button onClick={() => confirmPayment(p)} disabled={busy} style={ok}>Confirm</button>
                        <button onClick={() => rejectPayment(p)} disabled={busy} style={del}>Reject</button>
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          <h3 style={{ marginTop: 24 }}>{isOfficial ? 'Confirmed payments' : 'My payment history'}</h3>
          {errAt('pay-list')}
          {confirmedPayments.length === 0 && <p style={{ color: '#888' }}>No confirmed payments yet.</p>}
          {monthKeys.map((key) => {
            const list = groups[key]
            return (
              <div key={key || 'none'} style={styles.box}>
                <div style={{ ...styles.row, background: '#e8f8f0', fontWeight: 700 }}>
                  <span>{monthLabel(key)}</span><span>{kes(list.reduce((s, p) => s + p.amount, 0))}</span>
                </div>
                {list.map((p) => (
                  <div key={p.id} style={styles.row}>
                    <span style={{ flex: 2 }}>
                      <b>{nameOf(p.member_id)}</b>
                      <div style={{ fontSize: 12, color: '#888' }}>
                        {p.mpesa_code || 'no code'} • {fmtDate(p.paid_on || p.created_at)}
                        {p.confirmed_by ? ` • confirmed by ${nameOf(p.confirmed_by)}` : ''}
                      </div>
                    </span>
                    <span style={{ fontWeight: 600 }}>{kes(p.amount)}</span>
                    <span style={{ display: 'flex', gap: 6 }}>
                      {isTreasurer && p.member_id !== me.id && <button onClick={() => startEditPayment(p)} style={edit}>Edit</button>}
                      {isChair && isBroken && <button onClick={() => deletePayment(p)} style={del}>Delete</button>}
                    </span>
                  </div>
                ))}
              </div>
            )
          })}

          {rejectedPayments.length > 0 && (
            <>
              <h3 style={{ marginTop: 24 }}>Rejected</h3>
              <div style={styles.box}>
                {rejectedPayments.map((p) => (
                  <div key={p.id} style={{ ...styles.row, background: '#fff5f5' }}>
                    <span>
                      <b>{nameOf(p.member_id)}</b> — {kes(p.amount)}
                      <div style={{ fontSize: 12, color: '#c0392b' }}>Rejected • {p.mpesa_code} — the code did not match. Submit again with the right code.</div>
                    </span>
                    {isChair && isBroken && <button onClick={() => deletePayment(p)} style={del}>Delete</button>}
                  </div>
                ))}
              </div>
            </>
          )}
        </>
      )}

      {/* ============================ LOANS TAB ============================ */}
      {tab === 'loans' && (
        <>
          <h3>Request a loan</h3>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input type="number" min="1" placeholder="Amount you want (KES)" value={reqAmount} onChange={(e) => setReqAmount(e.target.value)} style={styles.input} />
            <label style={{ flex: 1, minWidth: 140, fontSize: 12, color: '#666' }}>I will return it by
              <input type="date" value={reqReturn} onChange={(e) => setReqReturn(e.target.value)} style={{ ...styles.input, width: '100%', boxSizing: 'border-box' }} />
            </label>
            <button onClick={requestLoan} disabled={busy} style={styles.button}>Request loan</button>
            {errAt('loan-request')}
          </div>
          <p style={{ fontSize: 12, color: '#888' }}>The Chairperson reviews your request and sets any interest when approving.</p>

          {/* requests */}
          {requestedLoans.filter((l) => mine(l.member_id)).length > 0 && (
            <>
              <h3 style={{ marginTop: 24 }}>Loan requests</h3>
              {errAt('loan-requests')}
              <div style={styles.box}>
                {requestedLoans.filter((l) => mine(l.member_id)).map((l) => (
                  <div key={l.id} style={{ borderBottom: '1px solid #eee' }}>
                    <div style={styles.row}>
                      <span>
                        <b>{nameOf(l.member_id)}</b> — {kes(l.amount)}
                        <div style={{ fontSize: 12, color: '#888' }}>asked {fmtDate(l.created_at)}{l.return_date ? ` • wants to return by ${fmtDate(l.return_date)}` : ''}</div>
                      </span>
                      {l.status === 'declined' ? pill('#ffe8e8', '#c0392b', 'Declined') :
                        canApproveLoan(l) ? pill('#fff3d6', '#8a5a00', 'Needs your approval') :
                        pill('#fff3d6', '#8a5a00', `Waiting for ${roleLabel(approverRoleFor(l))}`)}
                    </div>
                    {l.status === 'requested' && canApproveLoan(l) && (
                      apprId === l.id ? (
                        <div style={{ padding: 12, background: '#f3f7ff', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <input type="number" min="0" max="100" step="any" placeholder="Interest % (optional)" value={apprInterest} onChange={(e) => setApprInterest(e.target.value)} style={styles.input} />
                          <select value={apprType} onChange={(e) => setApprType(e.target.value)} style={styles.input}>
                            <option value="once">Interest charged once</option>
                            <option value="monthly">Interest every month</option>
                          </select>
                          <button onClick={() => approveLoan(l)} disabled={busy} style={ok}>Approve loan</button>
                          <button onClick={() => setApprId(null)} style={styles.grey}>Cancel</button>
                        </div>
                      ) : (
                        <div style={{ padding: '0 14px 12px', display: 'flex', gap: 6 }}>
                          <button onClick={() => { setApprId(l.id); setApprInterest(''); setApprType('once') }} style={ok}>Approve…</button>
                          <button onClick={() => declineLoan(l)} disabled={busy} style={del}>Decline</button>
                        </div>
                      )
                    )}
                    {l.member_id === me.id && (
                      <div style={{ padding: '0 14px 12px' }}><button onClick={() => cancelRequest(l)} disabled={busy} style={{ ...styles.small, background: '#999' }}>{l.status === 'declined' ? 'Remove' : 'Cancel request'}</button></div>
                    )}
                  </div>
                ))}
              </div>
            </>
          )}

          {/* who owes */}
          {isOfficial && (
            <>
              <h3 style={{ marginTop: 24, marginBottom: 8 }}>Who owes</h3>
              {owingList.length === 0 && <p style={{ color: '#888' }}>Nobody owes any loan right now.</p>}
              {owingList.length > 0 && (
                <div style={styles.box}>
                  {owingList.map(({ member, owed, repaid, balance }) => (
                    <div key={member.id} style={styles.row}>
                      <span><b>{member.full_name}</b><div style={{ fontSize: 12, color: '#888' }}>To repay {kes(owed)} • Repaid {kes(repaid)}</div></span>
                      <span style={{ fontWeight: 700, color: '#c0392b' }}>Owes {kes(balance)}</span>
                    </div>
                  ))}
                  <div style={{ ...styles.row, background: '#f5f5f5', fontWeight: 700 }}><span>Total loans out</span><span>{kes(totalLoansOut)}</span></div>
                </div>
              )}
            </>
          )}

          {/* approved loans */}
          <h3 style={{ marginTop: 24 }}>{isOfficial ? 'All loans' : 'My loans'}</h3>
          {approvedLoans.filter((l) => mine(l.member_id)).length === 0 && <p style={{ color: '#888' }}>No loans yet.</p>}
          {approvedLoans.filter((l) => mine(l.member_id)).map((l) => {
            const info = infoOf(l)
            const { owed, repaid, balance, cleared } = info
            const overdue = !cleared && l.return_date && l.return_date < todayISO()
            const reps = repayments.filter((r) => r.loan_id === l.id && pstatus(r) !== 'rejected')
            const canRepay = !cleared && (isTreasurer || l.member_id === me.id)
            return (
              <div key={l.id} style={{ ...styles.box, border: overdue ? '1px solid #f0b4ae' : '1px solid #eee' }}>
                <div style={{ ...styles.row, background: cleared ? '#e8f8f0' : overdue ? '#ffe8e8' : '#fffaf0' }}>
                  <span>
                    <b>{nameOf(l.member_id)}</b> — {kes(l.amount)}
                    <div style={{ fontSize: 12, color: '#666' }}>
                      Given {fmtDate(l.loan_date)}{l.return_date ? ` • Return by ${fmtDate(l.return_date)}` : ''}
                      {info.rate > 0 ? ` • ${info.rate}% ${info.monthly ? 'every month' : 'once'}` : ' • no interest'}
                    </div>
                    {info.monthly && info.rate > 0 && <div style={{ fontSize: 12, color: '#666' }}>{info.months} month{info.months === 1 ? '' : 's'} of interest {cleared ? 'when cleared' : 'so far'}: {kes(info.interest)}</div>}
                    {l.approved_by && <div style={{ fontSize: 12, color: '#888' }}>Approved by {nameOf(l.approved_by)}</div>}
                  </span>
                  {pill(cleared ? '#e8f8f0' : overdue ? '#ffe8e8' : '#fff3d6', cleared ? '#0f7a5a' : overdue ? '#c0392b' : '#8a5a00', cleared ? 'Repaid ✓' : overdue ? 'Overdue' : 'Active')}
                </div>
                <div style={{ ...styles.row, fontSize: 13 }}>
                  <span>To repay: <b>{kes(owed)}</b></span><span>Repaid: <b>{kes(repaid)}</b></span>
                  <span>Balance: <b style={{ color: cleared ? '#0f7a5a' : '#c0392b' }}>{kes(balance)}</b></span>
                </div>
                {repLoanId !== l.id && errAt('repay-' + l.id)}
                {reps.map((r) => (
                  <div key={r.id} style={{ ...styles.row, padding: '8px 14px', fontSize: 13, background: pstatus(r) === 'pending_treasurer' ? '#fff9e8' : '#fafafa' }}>
                    <span>
                      ↳ {pstatus(r) === 'confirmed' ? 'Repaid ' : 'PENDING '}{kes(r.amount)}
                      <span style={{ color: '#888' }}> • {r.mpesa_code || 'no code'} • {fmtDate(r.paid_on)}{r.confirmed_by ? ` • confirmed by ${nameOf(r.confirmed_by)}` : ''}</span>
                    </span>
                    <span style={{ display: 'flex', gap: 6 }}>
                      {canConfirmRepayment(r) && <button onClick={() => confirmRepayment(r)} disabled={busy} style={{ ...ok, padding: '4px 10px', fontSize: 12 }}>Confirm</button>}
                      {canConfirmRepayment(r) && <button onClick={() => rejectRepayment(r)} disabled={busy} style={{ ...del, padding: '4px 10px', fontSize: 12 }}>Reject</button>}
                      {isChair && isBroken && <button onClick={() => deleteRepayment(r)} style={{ ...del, padding: '4px 10px', fontSize: 12 }}>Delete</button>}
                    </span>
                  </div>
                ))}
                {repLoanId === l.id && (
                  <div style={{ padding: 12, background: '#f3f7ff', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input type="number" min="1" placeholder={`Amount (max ${balance})`} value={repAmount} onChange={(e) => setRepAmount(e.target.value)} style={styles.input} />
                    <input type="date" value={repDate} onChange={(e) => setRepDate(e.target.value)} style={styles.input} />
                    <input placeholder="M-Pesa code e.g. QK12345678" maxLength={10} value={repCode} onChange={(e) => setRepCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))} style={styles.input} />
                    <button onClick={() => addRepayment(l)} disabled={busy} style={styles.button}>{isTreasurer ? 'Save repayment' : 'Submit repayment'}</button>
                    <button onClick={() => setRepLoanId(null)} style={styles.grey}>Cancel</button>
                    {errAt('repay-' + l.id)}
                  </div>
                )}
                <div style={{ padding: '10px 14px', display: 'flex', gap: 8 }}>
                  {canRepay && repLoanId !== l.id && <button onClick={() => openRepay(l)} style={ok}>{isTreasurer ? '+ Record repayment' : '+ I repaid'}</button>}
                  {isChair && isBroken && <button onClick={() => deleteLoan(l)} disabled={busy} style={del}>Delete loan</button>}
                </div>
              </div>
            )
          })}
        </>
      )}

      {/* ============================ MEMBERS TAB (officials) ============================ */}
      {tab === 'members' && isOfficial && (
        <>

         <button onClick={() => setShowHelp(!showHelp)} style={{ ...styles.grey, marginBottom: 10 }}>
      {showHelp ? 'Hide Help' : '❓ How do I add a member?'}
    </button>
    {showHelp && <OfficialsHelp onClose={() => setShowHelp(false)} />}
          {canManageMembers ? (
            <>
              <h3>Add member</h3>
              <p style={{ color: '#666', marginTop: 0 }}>Give a temporary 6-number PIN. The member must choose their own PIN the first time they log in.</p>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                <input placeholder="Name" value={nName} onChange={(e) => setNName(e.target.value)} style={styles.input} />
                <input placeholder="Phone e.g. 0712345678" inputMode="tel" value={nPhone} onChange={(e) => setNPhone(e.target.value)} style={styles.input} />
                <button onClick={addMember} disabled={busy} style={styles.button}>Add member</button>
                {errAt('member-add')}
              </div>
            </>
          ) : (
            <p style={{ color: '#666' }}>Only the Secretary can add or edit members. You can see everyone{isChair ? ' and change roles' : ''}.</p>
          )}

{newMemberPin && (
  <div style={{ ...styles.card, background: '#e6f7ee', border: '2px solid #1f9d57' }}>
    <b>✅ {newMemberName} added!</b>
    <p style={{ margin: '8px 0' }}>
      Their PIN is: <b style={{ fontSize: 26, letterSpacing: 2 }}>{newMemberPin}</b>
    </p>
    <p style={{ fontSize: 13, color: '#555', margin: '0 0 10px' }}>
      Share this PIN with {newMemberName} on WhatsApp. They will log in with phone {newMemberPhone} + this PIN, then choose their own.
    </p>
    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
      <a
        href={`https://wa.me/254${newMemberPhone.slice(1)}?text=${encodeURIComponent(`Hi ${newMemberName}, you have been added to ${chama.name} on ChamaHarvest.\n\nTap here to log in: ${window.location.origin}/?login=1\nPhone: ${newMemberPhone}\nPIN: ${newMemberPin}\n\nPress LOG IN (not Join). You will be asked to keep it or choose your own PIN.`)}`}
        target="_blank" rel="noreferrer"
        style={{ ...styles.button, background: '#25a244', textDecoration: 'none', display: 'inline-block' }}
      >
        Share PIN on WhatsApp
      </a>
      <button onClick={() => { navigator.clipboard.writeText(newMemberPin); alert('PIN copied') }} style={styles.button}>
        Copy PIN
      </button>
      <button onClick={() => setNewMemberPin(null)} style={styles.grey}>Done</button>
    </div>
  </div>
)}

          <h3 style={{ marginTop: 24 }}>Members ({members.length})</h3>
          {errAt('members-list')}
          <div style={styles.box}>
            {members.map((m) =>
              editId === m.id ? (
                <div key={m.id} style={{ padding: 12, borderBottom: '1px solid #eee', background: '#f3f7ff' }}>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    <input value={eName} onChange={(e) => setEName(e.target.value)} placeholder="Name" style={styles.input} />
                    <input value={ePhone} disabled placeholder="Phone" style={{ ...styles.input, background: '#f0f0f0' }} />
                  </div>
                  {errAt('member-edit-' + m.id)}
                  <p style={{ fontSize: 12, color: '#888', margin: '6px 0' }}>Phone numbers cannot be changed here. If a number is wrong, delete the member and add them again.</p>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <button onClick={() => saveEdit(m)} disabled={busy} style={styles.button}>Save</button>
                    <button onClick={() => setEditId(null)} style={styles.grey}>Cancel</button>
                  </div>
                </div>
              ) : (
                <div key={m.id} style={styles.row}>
                  <span style={{ flex: 3 }}>
                    <b>{m.full_name}</b>
                    <div style={{ fontSize: 13, color: '#666' }}>{m.phone}</div>
                    {m.must_change_pin && <div style={{ fontSize: 11, color: '#8a5a00' }}>has not chosen their own PIN yet</div>}
                  </span>
                  <span style={{ flex: 2 }}>
                    {isChair && m.id !== me.id ? (
                      <select value={roleOf(m)} onChange={(e) => changeRole(m, e.target.value)} style={{ ...styles.input, minWidth: 0, width: '100%' }}>
                        {ROLES.filter((r) => r.value !== 'organizer' || roleOf(m) === 'organizer').map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
                      </select>
                    ) : pill(roleOf(m) === 'member' ? '#f0f0f0' : '#fff3d6', roleOf(m) === 'member' ? '#555' : '#8a5a00', roleLabel(roleOf(m)))}
                  </span>
                  {canManageMembers && (
                    <span style={{ display: 'flex', gap: 6 }}>
                      <button onClick={() => startEdit(m)} style={edit}>Edit</button>
                      <button onClick={() => deleteMember(m)} disabled={busy} style={del}>Delete</button>
                    </span>
                  )}
                </div>
              )
            )}
          </div>
        </>
      )}
    </div>
  )
}

class ErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null } }
  static getDerivedStateFromError(error) { return { error } }
  render() {
    if (this.state.error) {
      return <div style={{ padding: 20, fontFamily: 'sans-serif' }}><h2>Something went wrong</h2><p>{String(this.state.error?.message || this.state.error)}</p><button onClick={() => window.location.reload()} style={{ padding: 10 }}>Reload</button></div>
    }
    return this.props.children
  }
}

function AppInner() {
  const [showSplash, setShowSplash] = useState(true)
  const [member, setMember] = useState(null)
  const [screen, setScreen] = useState('login') // login | create | join | organizer | forgot
  const [needsPinChange, setNeedsPinChange] = useState(false)

  // If link has ?login=1, force Login screen
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.get('login') === '1') {
      setScreen('login')
    }
  }, [])

  // Show logo for 2.5 seconds, then go to Login - NEVER straight to dashboard
  useEffect(() => {
    const t = setTimeout(() => setShowSplash(false), 2500)
    return () => clearTimeout(t)
  }, [])

  // When they log in, check if they must change / keep PIN
  function handleLoggedIn(m) {
    sess.set(m.id)
    setMember(m)
    if (m.must_change_pin) {
      setNeedsPinChange(true)
    } else {
      setNeedsPinChange(false)
      setScreen('login')
    }
  }

  function handleLogout() {
    sess.clear()
    supabase.auth.signOut().catch(() => {})
    setMember(null)
    setNeedsPinChange(false)
    setScreen('login')
  }

  if (showSplash) return <SplashScreen />

  // 1. If they just logged in and must Keep / Change PIN, show that first
  if (member && needsPinChange) {
    return (
      <ChangePinScreen
        member={member}
        onDone={(updated) => {
          setMember(updated)
          setNeedsPinChange(false)
        }}
      />
    )
  }

  // 2. If logged in and PIN is fine, show chama
  if (member) {
    return <ChamaApp meId={member.id} meFallback={member} chamaId={member.chama_id} onLogout={handleLogout} />
  }

  // 3. Not logged in - show Login / Create / Join screens
  if (screen === 'create') {
    return <NewChamaScreen mode="chair" onBack={() => setScreen('login')} onCreated={handleLoggedIn} />
  }
  if (screen === 'organizer') {
    return <NewChamaScreen mode="organizer" onBack={() => setScreen('login')} onCreated={handleLoggedIn} />
  }
  if (screen === 'join') {
    return <JoinScreen onBack={() => setScreen('login')} onJoined={handleLoggedIn} goOrganizer={() => setScreen('organizer')} />
  }
  if (screen === 'forgot') {
    return <ForgotScreen onBack={() => setScreen('login')} />
  }

  // Default = Login
  return (
    <LoginScreen
      onLoggedIn={handleLoggedIn}
      goForgot={() => setScreen('forgot')}
      goCreate={() => setScreen('create')}
      goJoin={() => setScreen('join')}
      goOrganizer={() => setScreen('organizer')}
    />
  )
}

function OfficialsHelp({ onClose }) {
  return (
    <div style={{ ...styles.card, background: '#fff8e1', border: '1px solid #e0a800' }}>
      <b>How to add a member? Pick ONE way</b>
      <p><b>WAY 1 - YOU ADD THEM (Best for most people)</b><br/>
      Members -&gt; Add Member -&gt; Name + Phone -&gt; App makes PIN -&gt; Tap Share PIN on WhatsApp.<br/>
      Tell them: "Press LOG IN, not Join. Use phone + PIN."</p>
      <p><b>WAY 2 - THEY JOIN THEMSELVES</b><br/>
      Chama tab -&gt; Invite Panel -&gt; Send Join Code.<br/>
      They press JOIN and choose their OWN PIN. You send NO PIN in this way.</p>
      <p style={{ fontSize: 13, color: '#555', marginBottom: 10 }}>
        Don't do both for the same person or they will get confused.
      </p>
      <button onClick={onClose} style={styles.grey}>Close</button>
    </div>
  )
}

export default function App() {
  return <ErrorBoundary><AppInner /></ErrorBoundary>
}