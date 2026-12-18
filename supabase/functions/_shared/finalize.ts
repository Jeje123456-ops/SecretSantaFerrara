import { encryptToken, oneCycleDerangementsByCourse, randomToken, hashToken } from './draw.js'
import { fetchAllRows, isPastDeadline, serviceClient } from './supabase.ts'

export async function finalizeDraw(client = serviceClient()) {
  if (!await isPastDeadline(client)) throw new Error('Le iscrizioni non sono ancora chiuse secondo l’orario italiano.')
  const { data: state, error: stateError } = await client.from('draw_status').select('status,drawn_at,participant_count').eq('id', true).single()
  if (stateError) throw stateError
  if (state.status === 'drawn') return { status: 'drawn', created: false, drawn_at: state.drawn_at, participant_count: state.participant_count }

  const people = await fetchAllRows<{ id: string; course: 'DIURNO' | 'SERALE' | null }>((start, end) => client.from('participants').select('id,course').eq('status', 'APPROVED').not('verified_at', 'is', null).order('id').range(start, end))
  if (!people || people.length < 2) throw new Error('Servono almeno due partecipanti approvati per avviare l’estrazione.')

  const pairs = oneCycleDerangementsByCourse(people)
  const rows = await Promise.all(pairs.map(async (pair) => {
    const token = randomToken()
    const encrypted = await encryptToken(token)
    return { ...pair, token_hash: await hashToken(token), ...encrypted }
  }))

  const { data: result, error: commitError } = await client.rpc('commit_secret_santa_draw', { p_rows: rows })
  if (commitError) throw commitError
  const { data: finalState, error: finalError } = await client.from('draw_status').select('status,drawn_at,participant_count').eq('id', true).single()
  if (finalError) throw finalError
  return { ...result, status: finalState.status, drawn_at: finalState.drawn_at, participant_count: finalState.participant_count }
}
