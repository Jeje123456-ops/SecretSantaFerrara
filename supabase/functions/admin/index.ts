import { errorMessage, json, preflight } from '../_shared/http.ts'
import { finalizeDraw } from '../_shared/finalize.ts'
import { fetchAllRows, isAdmin, isPastDeadline, serviceClient, signedInUser } from '../_shared/supabase.ts'

async function overview(client: ReturnType<typeof serviceClient>, query = '') {
  const [participants, jobs, { data: draw, error: drawError }, { data: campaign, error: campaignError }] = await Promise.all([
    fetchAllRows((start, end) => client.from('participants').select('id,first_name,last_name,email,course,wishlist,created_at,verified_at').order('created_at', { ascending: false }).range(start, end)),
    fetchAllRows((start, end) => client.from('email_jobs').select('participant_id,kind,status,last_error,attempts,updated_at').order('created_at').range(start, end)),
    client.from('draw_status').select('status,drawn_at,participant_count').eq('id', true).single(),
    client.from('campaign_settings').select('activation_approved,registration_enabled,registration_closes_at').eq('id', true).single(),
  ])
  if (drawError) throw drawError
  if (campaignError) throw campaignError

  const people = participants || []
  const allJobs = jobs || []
  const visible = query ? people.filter((person) => `${person.first_name} ${person.last_name} ${person.email}`.toLocaleLowerCase('it').includes(query.toLocaleLowerCase('it'))) : people
  const jobMap = new Map<string, Record<string, string>>()
  for (const job of allJobs) {
    const current = jobMap.get(job.participant_id) || {}
    current[job.kind] = job.status
    jobMap.set(job.participant_id, current)
  }
  return {
    stats: {
      total: people.length,
      verified: people.filter((person) => Boolean(person.verified_at)).length,
      pending: people.filter((person) => !person.verified_at).length,
      diurno: people.filter((person) => person.course === 'DIURNO').length,
      serale: people.filter((person) => person.course === 'SERALE').length,
    },
    draw,
    campaign: {
      ...campaign,
      status: Date.now() > new Date(campaign.registration_closes_at).getTime() ? 'closed' : (campaign.activation_approved && campaign.registration_enabled ? 'open' : 'inactive'),
    },
    participants: visible.map((person) => ({
      ...person,
      verification_email: jobMap.get(person.id)?.verification || 'in attesa',
      confirmation_email: jobMap.get(person.id)?.confirmation || 'in attesa',
      reveal_email: jobMap.get(person.id)?.reveal || 'in attesa',
      wishlist: undefined,
    })),
    emailErrors: allJobs.filter((job) => job.status === 'error').map((job) => ({ participant_id: job.participant_id, kind: job.kind, last_error: job.last_error, attempts: job.attempts, updated_at: job.updated_at })),
  }
}

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  const client = serviceClient()
  try {
    const user = await signedInUser(request, client)
    if (!user || !await isAdmin(user.id, client)) return json(request, { message: 'Accesso riservato agli organizzatori autorizzati.' }, 403)
    const body = await request.json()
    const action = String(body.action || 'overview')
    if (action === 'overview' || action === 'search') {
      const query = action === 'search' ? String(body.query || '').trim().slice(0, 100) : ''
      return json(request, await overview(client, query))
    }
    if (action === 'remove') {
      if (await isPastDeadline(client)) return json(request, { message: 'Le iscrizioni sono chiuse: non è più possibile modificare i partecipanti.' }, 409)
      const id = String(body.participant_id || '')
      if (!/^[0-9a-f-]{36}$/i.test(id)) return json(request, { message: 'Partecipante non valido.' }, 400)
      const { error } = await client.auth.admin.deleteUser(id)
      if (error) throw error
      return json(request, { message: 'Iscrizione rimossa.' })
    }
    if (action === 'draw') {
      const result = await finalizeDraw(client)
      return json(request, { ...result, message: result.created ? 'Estrazione avviata. Le email saranno inviate automaticamente.' : 'L’estrazione era già stata completata.' })
    }
    return json(request, { message: 'Operazione non riconosciuta.' }, 400)
  } catch (error) {
    console.error('admin endpoint failed', errorMessage(error))
    return json(request, { message: errorMessage(error) }, 500)
  }
})
