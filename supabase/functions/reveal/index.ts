import { hashToken } from '../_shared/draw.js'
import { errorMessage, json, preflight } from '../_shared/http.ts'
import { serviceClient } from '../_shared/supabase.ts'

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  try {
    const body = await request.json()
    const token = typeof body.token === 'string' ? body.token : ''
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) return json(request, { message: 'Link personale non valido.' }, 401)
    const client = serviceClient()
    const { data: state, error: stateError } = await client.from('draw_status').select('status').eq('id', true).single()
    if (stateError) throw stateError
    if (state.status !== 'drawn') return json(request, { message: 'La rivelazione non è ancora disponibile.' }, 409)

    const tokenHash = await hashToken(token)
    const { data: tokenRecord, error: tokenError } = await client.from('reveal_tokens').select('participant_id').eq('token_hash', tokenHash).maybeSingle()
    if (tokenError) throw tokenError
    if (!tokenRecord) return json(request, { message: 'Link personale non valido.' }, 401)
    const [{ data: assignment, error: assignmentError }, { data: giver, error: giverError }] = await Promise.all([
      client.from('draw_assignments').select('receiver_id').eq('giver_id', tokenRecord.participant_id).maybeSingle(),
      client.from('participants').select('course').eq('id', tokenRecord.participant_id).single(),
    ])
    if (assignmentError) throw assignmentError
    if (giverError) throw giverError
    if (!assignment) return json(request, { message: 'Assegnazione non disponibile.' }, 404)
    const { data: recipient, error: recipientError } = await client.from('participants').select('first_name,last_name,wishlist').eq('id', assignment.receiver_id).single()
    if (recipientError) throw recipientError
    await client.from('reveal_tokens').update({ revealed_at: new Date().toISOString() }).eq('participant_id', tokenRecord.participant_id)
    return json(request, { ...recipient, giver_course: giver.course })
  } catch (error) {
    console.error('reveal failed', errorMessage(error))
    return json(request, { message: 'Non è stato possibile aprire la rivelazione.' }, 500)
  }
})
