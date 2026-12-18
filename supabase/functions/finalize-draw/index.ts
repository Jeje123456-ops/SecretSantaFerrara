import { errorMessage, json, preflight, secureEqual } from '../_shared/http.ts'
import { finalizeDraw } from '../_shared/finalize.ts'
import { isAdmin, isPastDeadline, serviceClient, signedInUser } from '../_shared/supabase.ts'

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  const schedulerSecret = Deno.env.get('SCHEDULER_SECRET') || ''
  const cronSecret = request.headers.get('x-cron-secret') || ''
  const client = serviceClient()
  try {
    const schedulerCall = Boolean(schedulerSecret && secureEqual(cronSecret, schedulerSecret))
    let authorized = schedulerCall
    if (!authorized) {
      const user = await signedInUser(request, client)
      authorized = Boolean(user && await isAdmin(user.id, client))
    }
    if (!authorized) return json(request, { message: 'Operazione non autorizzata' }, 401)
    if (schedulerCall && !await isPastDeadline(client)) return json(request, { status: 'waiting', message: 'Le iscrizioni sono ancora aperte.' })
    const result = await finalizeDraw(client)
    return json(request, { ...result, message: result.created ? 'Estrazione completata.' : 'L’estrazione era già stata completata.' })
  } catch (error) {
    if (schedulerSecret && secureEqual(cronSecret, schedulerSecret) && errorMessage(error).includes('almeno due partecipanti')) {
      return json(request, { status: 'waiting', message: 'Servono almeno due partecipanti approvati per ciascun turno presente.' })
    }
    console.error('finalize-draw failed', errorMessage(error))
    return json(request, { message: errorMessage(error) }, 409)
  }
})
