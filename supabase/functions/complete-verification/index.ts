import { errorMessage, json, preflight } from '../_shared/http.ts'
import { serviceClient, signedInUser } from '../_shared/supabase.ts'

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  const client = serviceClient()
  try {
    const user = await signedInUser(request, client)
    if (!user || !user.email_confirmed_at) return json(request, { message: 'Verifica email non completata' }, 401)
    const { data: participant, error } = await client.from('participants').select('id,verified_at').eq('id', user.id).maybeSingle()
    if (error) throw error
    if (!participant?.verified_at) return json(request, { message: 'Iscrizione non trovata' }, 404)
    return json(request, { verified: true, confirmationEmailQueued: true })
  } catch (error) {
    console.error('complete-verification failed', errorMessage(error))
    return json(request, { message: 'Non è stato possibile confermare l’iscrizione.' }, 500)
  }
})
