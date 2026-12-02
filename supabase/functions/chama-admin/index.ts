import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const URL_ = Deno.env.get('SUPABASE_URL')!
const ANON = Deno.env.get('SUPABASE_ANON_KEY')!
const SERVICE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const admin = createClient(URL_, SERVICE, { auth: { persistSession: false } })

const DOMAIN = 'chama.local'            // must match AUTH_DOMAIN in App.jsx
const DEFAULT_PIN = '111111'

// which websites may call this function (set the ALLOWED_ORIGINS secret, comma separated)
const ALLOWED = (Deno.env.get('ALLOWED_ORIGINS') || 'http://localhost:5173').split(',').map((o) => o.trim())
const corsFor = (req: Request) => {
  const origin = req.headers.get('Origin') || ''
  return {
    'Access-Control-Allow-Origin': ALLOWED.includes(origin) ? origin : ALLOWED[0],
    'Vary': 'Origin',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  }
}

function bad(msg: string): never { throw new Error(msg) }
const norm = (r?: string) => (r === 'chairlady' ? 'chairperson' : r || 'member')
const emailFor = (phone: string) => `${phone}@${DOMAIN}`
const cleanPhone = (p: unknown) => {
  const s = String(p || '').replace(/[\s-]/g, '')
  if (!/^(0|\+?254)[17]\d{8}$/.test(s)) return null
  const d = s.replace(/\D/g, '')
  return d.startsWith('254') ? '0' + d.slice(3) : d
}
const makeJoinCode = (name: string) => {
  const word = (String(name).toUpperCase().match(/[A-Z]+/g) || ['CHAMA'])[0].slice(0, 6) || 'CHAMA'
  return `${word}-${Math.floor(1000 + Math.random() * 9000)}`
}
const makeChairCode = () => 'CH-' + Math.floor(100000 + Math.random() * 900000)

// who is calling, and are they an active member of this chama?
async function caller(req: Request, chamaId: string) {
  const token = (req.headers.get('Authorization') || '').replace('Bearer ', '')
  const { data } = await admin.auth.getUser(token)
  if (!data?.user) bad('Please log in again.')
  const { data: m } = await admin.from('members').select('*').eq('chama_id', chamaId).eq('auth_user_id', data.user!.id).maybeSingle()
  if (!m || (m.status && m.status !== 'active')) bad('You are not in this chama.')
  return m
}

// one person = one Auth account. If the phone already has one, the PIN must match it.
async function authUserFor(phone: string, pin: string) {
  const { data: rows } = await admin.from('members').select('auth_user_id').eq('phone', phone).not('auth_user_id', 'is', null).limit(1)
  if (rows?.length) {
    const probe = createClient(URL_, ANON, { auth: { persistSession: false } })
    const { data, error } = await probe.auth.signInWithPassword({ email: emailFor(phone), password: pin })
    if (error) bad('This phone number already has an account with a different PIN. Use that same PIN.')
    return { id: data.user!.id, created: false }
  }
  const { data, error } = await admin.auth.admin.createUser({ email: emailFor(phone), password: pin, email_confirm: true })
  if (error) bad(error.message)
  return { id: data.user!.id, created: true }
}
const dropUser = async (u: { id: string; created: boolean }) => { if (u.created) await admin.auth.admin.deleteUser(u.id) }

const actions: Record<string, (p: any, req: Request) => Promise<any>> = {
  async create_chama(p) {
    const organizer = p.mode === 'organizer'
    const ph = cleanPhone(p.phone) ?? bad('Enter a valid phone number.')
    if (!/^\d{6}$/.test(p.pin) || p.pin === DEFAULT_PIN) bad(`Choose a 6-number PIN (not ${DEFAULT_PIN}).`)
    if (!String(p.chamaName || '').trim()) bad('Enter the chama name.')
    if (!String(p.name || '').trim()) bad('Enter your name.')
    if (!['Pochi', 'Till', 'Paybill'].includes(p.payType) || !p.payNumber || !p.payName) bad('Enter where members send contributions.')
    const amt = Number(p.amount)
    if (!Number.isInteger(amt) || amt <= 0) bad('Enter the monthly amount as a whole number.')

    const user = await authUserFor(ph, p.pin)
    let chamaId: string | null = null
    try {
      let chama: any = null
      for (let i = 0; i < 6 && !chama; i++) {
        const code = makeJoinCode(p.chamaName)
        const { data: taken } = await admin.from('chamas').select('id').ilike('join_code', code).limit(1)
        if (taken?.length) continue
        const { data, error } = await admin.from('chamas').insert({
          name: String(p.chamaName).trim(), monthly_amount: amt, payment_type: p.payType, payment_number: p.payNumber, payment_name: p.payName,
          chair_confirmed: !organizer, chair_code: organizer ? makeChairCode() : null, join_code: code,
        }).select().single()
        if (error) bad(error.message)
        chama = data
      }
      if (!chama) bad('Could not make a join code. Please try again.')
      chamaId = chama.id
      const { data: member, error } = await admin.from('members').insert({
        chama_id: chama.id, full_name: String(p.name).trim(), phone: ph, role: organizer ? 'organizer' : 'chairperson',
        status: 'active', must_change_pin: false, auth_user_id: user.id,
      }).select().single()
      if (error) bad(error.message)
      return { member }
    } catch (e) {
      if (chamaId) await admin.from('chamas').delete().eq('id', chamaId)
      await dropUser(user)
      throw e
    }
  },

  async join_chama(p) {
    const code = String(p.code || '').trim().toUpperCase().replace(/\s+/g, '-')
    if (!/^[A-Z0-9-]+$/.test(code)) bad('A Join Code has only letters, numbers and a dash, e.g. UMOJA-4821.')
    const ph = cleanPhone(p.phone) ?? bad('Enter a valid phone number.')
    if (!String(p.name || '').trim()) bad('Enter your name.')
    if (!/^\d{6}$/.test(p.pin) || p.pin === DEFAULT_PIN) bad(`Choose a 6-number PIN (not ${DEFAULT_PIN}).`)
    const { data: found } = await admin.from('chamas').select('*').ilike('join_code', code).limit(1)
    const chama = found?.[0] ?? bad('That Join Code is not right. Check it with your Chair, Treasurer or Secretary.')
    const { data: dup } = await admin.from('members').select('id').eq('chama_id', chama.id).eq('phone', ph)
    if (dup?.length) bad('You are already in this chama. Go back and log in with your phone and PIN.')

    const user = await authUserFor(ph, p.pin)
    try {
      const claimsChair = !!p.chair && chama.chair_confirmed === false && !!chama.chair_code &&
        String(p.chair).trim().toUpperCase() === String(chama.chair_code).toUpperCase()
      const { data: member, error } = await admin.from('members').insert({
        chama_id: chama.id, full_name: String(p.name).trim(), phone: ph, role: claimsChair ? 'chairperson' : 'member',
        status: 'active', must_change_pin: false, auth_user_id: user.id,
      }).select().single()
      if (error) bad(error.message)
      if (claimsChair) await admin.from('chamas').update({ chair_confirmed: true, chair_code: null }).eq('id', chama.id)
      return { member }
    } catch (e) { await dropUser(user); throw e }
  },

  async add_member(p, req) {
    const me = await caller(req, p.chamaId)
    if (!['chairperson', 'secretary', 'organizer'].includes(norm(me.role))) bad('Only the Secretary or Chairperson can add members.')
    const ph = cleanPhone(p.phone) ?? bad('Enter a valid phone number.')
    if (!String(p.name || '').trim()) bad('Enter the name.')
    const { data: dup } = await admin.from('members').select('id').eq('chama_id', p.chamaId).eq('phone', ph)
    if (dup?.length) bad('A member with this phone number already exists.')

    const { data: existing } = await admin.from('members').select('auth_user_id').eq('phone', ph).not('auth_user_id', 'is', null).limit(1)
    let userId: string, created = false
    if (existing?.length) userId = existing[0].auth_user_id
    else {
      if (!/^\d{6}$/.test(p.pin)) bad('Give a temporary PIN of 6 numbers.')
      const { data, error } = await admin.auth.admin.createUser({ email: emailFor(ph), password: p.pin, email_confirm: true })
      if (error) bad(error.message)
      userId = data.user!.id; created = true
    }
    const { data: member, error } = await admin.from('members').insert({
      chama_id: p.chamaId, full_name: String(p.name).trim(), phone: ph, role: 'member', status: 'active',
      must_change_pin: created, auth_user_id: userId,
    }).select().single()
    if (error) { if (created) await admin.auth.admin.deleteUser(userId); bad(error.message) }
    return { member, existing: !created }
  },

  // anyone can ask; same answer whether or not the number exists
  async request_reset(p) {
    const ph = cleanPhone(p.phone)
    if (!ph) bad('Enter your phone number, e.g. 0712345678.')
    const { data: ms } = await admin.from('members').select('id,chama_id').eq('phone', ph)
    for (const m of ms || []) {
      const { data: open } = await admin.from('pin_reset_requests').select('id').eq('member_id', m.id).eq('status', 'pending')
      if (!open?.length) await admin.from('pin_reset_requests').insert({ chama_id: m.chama_id, member_id: m.id, phone: ph, status: 'pending' })
    }
    return { ok: true }
  },

  async approve_reset(p, req) {
    const { data: r } = await admin.from('pin_reset_requests').select('*').eq('id', p.requestId).single()
    if (!r || r.status !== 'pending') bad('This request is no longer pending.')
    const me = await caller(req, r.chama_id)
    if (!['chairperson', 'treasurer', 'secretary', 'organizer'].includes(norm(me.role))) bad('Only an official can approve PIN resets.')
    if (r.member_id === me.id) bad('Ask another official to approve your own request.')
    const { data: target } = await admin.from('members').select('*').eq('id', r.member_id).single()
    if (!target?.auth_user_id) bad('This member has no login account yet.')
    const { error } = await admin.auth.admin.updateUserById(target.auth_user_id, { password: DEFAULT_PIN })
    if (error) bad(error.message)
    await admin.from('members').update({ must_change_pin: true }).eq('auth_user_id', target.auth_user_id)
    await admin.from('pin_reset_requests').update({ status: 'approved', handled_by: me.id, handled_at: new Date().toISOString() }).eq('id', r.id)
    return { name: target.full_name }
  },

  async claim_chair(p, req) {
    const me = await caller(req, p.chamaId)
    if (norm(me.role) === 'organizer') bad('The Organizer cannot claim the chair. Share the Chair code with your Chair.')
    const { data: chama } = await admin.from('chamas').select('chair_code,chair_confirmed').eq('id', p.chamaId).single()
    if (!chama || chama.chair_confirmed !== false) bad('This chama already has a confirmed Chair.')
    if (!chama.chair_code || String(p.code || '').trim().toUpperCase() !== String(chama.chair_code).toUpperCase())
      bad('That Chair code is not right. Ask the person who started the chama for the Chair code.')
    const a = await admin.from('members').update({ role: 'chairperson' }).eq('id', me.id)
    if (a.error) bad(a.error.message)
    const b = await admin.from('chamas').update({ chair_confirmed: true, chair_code: null }).eq('id', p.chamaId)
    if (b.error) bad(b.error.message)
    return { ok: true }
  },

  async delete_chama(p, req) {
    const me = await caller(req, p.chamaId)
    if (norm(me.role) !== 'chairperson') bad('Only the Chairperson can delete the chama.')
    const { data: c } = await admin.from('chamas').select('status').eq('id', p.chamaId).single()
    if (c?.status !== 'broken') bad('A chama can only be deleted after it is marked broken.')
    const { data: loans } = await admin.from('loans').select('id').eq('chama_id', p.chamaId)
    const ids = (loans || []).map((l: any) => l.id)
    if (ids.length) { const r = await admin.from('loan_repayments').delete().in('loan_id', ids); if (r.error) bad(r.error.message) }
    for (const t of ['loans', 'payments', 'pin_reset_requests', 'members']) {
      const r = await admin.from(t).delete().eq('chama_id', p.chamaId)
      if (r.error) bad(r.error.message)
    }
    const r = await admin.from('chamas').delete().eq('id', p.chamaId)
    if (r.error) bad(r.error.message)
    return { ok: true }
  },
}

Deno.serve(async (req) => {
  const cors = corsFor(req)
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })
  const reply = (b: unknown) => new Response(JSON.stringify(b), { headers: { ...cors, 'Content-Type': 'application/json' } })
  try {
    const { action, ...p } = await req.json()
    const fn = actions[action] ?? bad('Unknown action')
    return reply(await fn(p, req))
  } catch (e) {
    return reply({ error: (e as Error).message || String(e) })
  }
})