import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

export const supabaseReady = Boolean(url && anonKey && !url.includes('YOUR_PROJECT'))
export const registrationEnabled = import.meta.env.VITE_REGISTRATION_ENABLED === 'true'
export const supabase = supabaseReady ? createClient(url, anonKey, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
}) : null

export const italianDeadline = new Date('2026-12-18T23:59:59+01:00')

export function getHashRoute() {
  const raw = window.location.hash.slice(1)
  const [path = '/', query = ''] = raw.split('?')
  return { path: path || '/', params: new URLSearchParams(query) }
}
