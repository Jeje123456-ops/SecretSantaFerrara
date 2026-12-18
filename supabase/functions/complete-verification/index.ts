import { errorMessage, json, preflight } from '../_shared/http.ts'
import { serviceClient, signedInUser } from '../_shared/supabase.ts'

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  const client = serviceClient()
  try {
    const user = await signedInUser(request, client)
    if (!user || !user.phone_confirmed_at) return json(request, { message: 'Verifica SMS non completata.' }, 401)
    const { data: participant, error } = await client.from('participants').select('id,phone,status,phone_verified_at').eq('id', user.id).maybeSingle()
    if (error) throw error
    if (!participant?.phone_verified_at || participant.phone !== user.phone) return json(request, { message: 'Richiesta verificata non trovata.' }, 404)
    if (participant.status !== 'PENDING') return json(request, { message: 'La richiesta non è in attesa di approvazione.' }, 409)
    return json(request, { verified: true, status: 'PENDING', approvalEmailQueued: true })
  } catch (error) {
    console.error('complete-verification failed', errorMessage(error))
    return json(request, { message: 'Non è stato possibile salvare la richiesta verificata.' }, 500)
  }
})
