import { createClient } from '@supabase/supabase-js'

// Vercel / .env values sometimes arrive with quotes, spaces, a trailing slash or a path
// such as /rest/v1. Supabase then answers "Invalid path specified in request URL".
// Keep only the plain address: https://xxxx.supabase.co
const clean = (v) => String(v || '').trim().replace(/^["']|["']$/g, '')
function cleanUrl(raw) {
  const v = clean(raw)
  try { return new URL(v).origin } catch { return v }
}

const supabaseUrl = cleanUrl(import.meta.env.VITE_SUPABASE_URL)
const supabaseKey = clean(import.meta.env.VITE_SUPABASE_ANON_KEY)

if (!supabaseUrl || !supabaseKey) {
  console.error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY. Add both in Vercel > Settings > Environment Variables, then redeploy.')
}

export const supabase = createClient(supabaseUrl, supabaseKey)