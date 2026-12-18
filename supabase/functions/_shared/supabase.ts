import { createClient } from 'npm:@supabase/supabase-js@2'

export function serviceClient() {
  const url = Deno.env.get('SUPABASE_URL')
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')
  if (!url || !key) throw new Error('Configurazione Supabase incompleta')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}

export async function fetchAllRows<T>(build: (start: number, end: number) => PromiseLike<{ data: T[] | null; error: unknown }>, pageSize = 500) {
  const rows: T[] = []
  for (let start = 0; ; start += pageSize) {
    const { data, error } = await build(start, start + pageSize - 1)
    if (error) throw error
    rows.push(...(data || []))
    if (!data || data.length < pageSize) return rows
  }
}

export async function signedInUser(request: Request, client = serviceClient()) {
  const authorization = request.headers.get('authorization') || ''
  const token = authorization.replace(/^Bearer\s+/i, '')
  if (!token) return null
  const { data, error } = await client.auth.getUser(token)
  if (error || !data.user) return null
  return data.user
}

export async function isAdmin(userId: string, client = serviceClient()) {
  const { data, error } = await client.from('admin_users').select('user_id').eq('user_id', userId).maybeSingle()
  if (error) throw error
  return Boolean(data)
}

export async function isCampaignOpen(client = serviceClient()) {
  const [{ data, error }, { data: draw, error: drawError }] = await Promise.all([
    client.from('campaign_settings').select('activation_approved,registration_enabled,registration_closes_at').eq('id', true).single(),
    client.from('draw_status').select('status').eq('id', true).single(),
  ])
  if (error) throw error
  if (drawError) throw drawError
  return data.activation_approved && data.registration_enabled && draw.status === 'open' && Date.now() <= new Date(data.registration_closes_at).getTime()
}

export async function isPastDeadline(client = serviceClient()) {
  const { data, error } = await client.from('campaign_settings').select('registration_closes_at').eq('id', true).single()
  if (error) throw error
  return Date.now() > new Date(data.registration_closes_at).getTime()
}
