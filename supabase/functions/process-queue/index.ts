import { appBaseUrl, approvalRequestEmail, confirmationEmail, revealEmail, sendEmail, type Participant } from '../_shared/email.ts'
import { decryptToken } from '../_shared/draw.js'
import { errorMessage, json, preflight, secureEqual } from '../_shared/http.ts'
import { serviceClient } from '../_shared/supabase.ts'

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)
  const expected = Deno.env.get('SCHEDULER_SECRET') || ''
  if (!expected || !secureEqual(request.headers.get('x-cron-secret') || '', expected)) return json(request, { message: 'Operazione non autorizzata' }, 401)

  const client = serviceClient()
  try {
    const { data: jobs, error: claimError } = await client.rpc('claim_secret_santa_email_jobs', { p_limit: 20 })
    if (claimError) throw claimError
    if (!jobs?.length) return json(request, { processed: 0, sent: 0, errors: 0 })

    const participantIds = [...new Set(jobs.map((job: { participant_id: string }) => job.participant_id))]
    const [{ data: people, error: peopleError }, { data: tokens, error: tokenError }] = await Promise.all([
      client.from('participants').select('id,first_name,last_name,email,phone,phone_verified_at,created_at,course,wishlist,status').in('id', participantIds),
      client.from('reveal_tokens').select('participant_id,token_ciphertext,token_iv').in('participant_id', participantIds),
    ])
    if (peopleError) throw peopleError
    if (tokenError) throw tokenError
    const byId = new Map<string, Participant>((people || []).map((person: Participant) => [person.id, person]))
    const tokenById = new Map<string, { token_ciphertext: string; token_iv: string }>((tokens || []).map((token: { participant_id: string; token_ciphertext: string; token_iv: string }) => [token.participant_id, token]))
    let sent = 0
    let failures = 0

    for (const job of jobs as Array<{ job_id: string; participant_id: string; kind: 'approval_request' | 'confirmation' | 'reveal' }>) {
      const person = byId.get(job.participant_id)
      try {
        if (!person) throw new Error('Partecipante non disponibile')
        let content: { subject: string; html: string; text: string }
        let recipient = person.email
        if (job.kind === 'approval_request') {
          recipient = Deno.env.get('ADMIN_EMAIL') || ''
          if (!recipient) throw new Error('Manca ADMIN_EMAIL')
          content = approvalRequestEmail(person)
        } else if (job.kind === 'confirmation') {
          if (person.status !== 'APPROVED') throw new Error('La conferma è riservata alle iscrizioni approvate')
          content = confirmationEmail(person)
        } else {
          if (person.status !== 'APPROVED') throw new Error('L’estrazione è riservata alle iscrizioni approvate')
          const stored = tokenById.get(job.participant_id)
          if (!stored) throw new Error('Token personale non disponibile')
          const token = await decryptToken(stored.token_ciphertext, stored.token_iv)
          const revealUrl = `${appBaseUrl()}/#/reveal?token=${encodeURIComponent(token)}`
          content = revealEmail(person, revealUrl)
        }
        const providerId = await sendEmail(recipient, content.subject, content.html, content.text, `secret-santa/${job.kind}/${job.participant_id}`)
        const { error: updateError } = await client.from('email_jobs').update({ status: 'sent', provider_id: providerId, updated_at: new Date().toISOString(), last_error: null }).eq('id', job.job_id)
        if (updateError) throw updateError
        sent++
      } catch (error) {
        failures++
        const message = errorMessage(error).slice(0, 500)
        console.error('email job failed', job.kind, job.participant_id, message)
        await client.from('email_jobs').update({ status: 'error', last_error: message, updated_at: new Date().toISOString() }).eq('id', job.job_id)
      }
    }
    return json(request, { processed: jobs.length, sent, errors: failures })
  } catch (error) {
    console.error('process-queue failed', errorMessage(error))
    return json(request, { message: 'Impossibile elaborare la coda delle email.' }, 500)
  }
})
