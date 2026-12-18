import { errorMessage, json, preflight } from '../_shared/http.ts'
import { appBaseUrl, sendEmail, verificationEmail } from '../_shared/email.ts'
import { hmacHash, randomToken } from '../_shared/draw.js'
import { isCampaignOpen, serviceClient } from '../_shared/supabase.ts'

const schoolEmail = /^[^\s@]+@iissferrara\.edu\.it$/i

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)

  const client = serviceClient()
  try {
    const body = await request.json()
    const firstName = String(body.first_name || '').trim()
    const lastName = String(body.last_name || '').trim()
    const email = String(body.email || '').trim().toLowerCase()
    const course = String(body.course || '').toUpperCase()
    const wishlist = String(body.wishlist || '').trim()
    if (body.website) return json(request, { accepted: true }, 202)
    if (!firstName || firstName.length > 70 || !lastName || lastName.length > 70 || !schoolEmail.test(email) || email.length > 254 || !['DIURNO', 'SERALE'].includes(course) || wishlist.length > 500 || body.privacy_ack !== true) {
      return json(request, { message: 'Controlla i dati inseriti: usa l’email istituzionale e seleziona il corso.' }, 400)
    }

    if (!await isCampaignOpen(client)) return json(request, { message: 'Le iscrizioni non sono attive o sono concluse.' }, 403)

    const sourceIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown-ip'
    const [emailHash, ipHash] = await Promise.all([hmacHash(`email:${email}`), hmacHash(`ip:${sourceIp}`)])
    const { data: permitted, error: limitError } = await client.rpc('consume_registration_attempt', {
      p_email_hash: emailHash,
      p_ip_hash: ipHash,
    })
    if (limitError) throw limitError
    if (!permitted) return json(request, { message: 'Hai effettuato troppi tentativi. Riprova tra un’ora.' }, 429)

    const redirectTo = `${appBaseUrl()}/`
    const { data: existing, error: existingError } = await client.from('participants').select('id,verified_at').eq('email', email).maybeSingle()
    if (existingError) throw existingError

    if (existing && existing.verified_at) return json(request, { accepted: true }, 202)

    let intent = ''
    if (!existing) {
      intent = randomToken()
      const { error: intentError } = await client.from('registration_intents').insert({ intent_token: intent, email, expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString() })
      if (intentError) throw intentError
    }
    const { data: linkData, error: linkError } = existing
      ? await client.auth.admin.generateLink({ type: 'magiclink', email, options: { redirectTo } })
      : await client.auth.admin.generateLink({
        type: 'signup',
        email,
        password: crypto.randomUUID() + crypto.randomUUID(),
        options: { redirectTo, data: { first_name: firstName, last_name: lastName, course, wishlist, privacy_ack: true, secret_santa_registration: true, registration_intent: intent } },
      })
    if (linkError?.message?.toLowerCase().includes('already')) return json(request, { accepted: true }, 202)
    const actionLink = linkData?.properties?.action_link
    if (linkError || !actionLink) throw linkError || new Error('Impossibile creare il link di verifica')
    const participantId = existing?.id || linkData?.user?.id
    if (!participantId) return json(request, { accepted: true }, 202)
    const message = verificationEmail(actionLink)
    const linkHash = await hmacHash(`verification-link:${actionLink}`)
    const { data: previousJob, error: previousJobError } = await client.from('email_jobs').select('attempts').eq('participant_id', participantId).eq('kind', 'verification').maybeSingle()
    if (previousJobError) throw previousJobError
    const { error: saveJobError } = await client.from('email_jobs').upsert({
      participant_id: participantId,
      kind: 'verification',
      status: 'sending',
      attempts: (previousJob?.attempts || 0) + 1,
      updated_at: new Date().toISOString(),
      last_error: null,
    }, { onConflict: 'participant_id,kind' })
    if (saveJobError) throw saveJobError
    try {
      const providerId = await sendEmail(email, 'Conferma la tua email · Secret Santa Ferrara', message, `Conferma il tuo indirizzo email per completare l’iscrizione: ${actionLink}`, `secret-santa/verification/${linkHash}`)
      const { error: markError } = await client.from('email_jobs').update({ status: 'sent', provider_id: providerId, updated_at: new Date().toISOString(), last_error: null }).eq('participant_id', participantId).eq('kind', 'verification')
      if (markError) throw markError
    } catch (error) {
      await client.from('email_jobs').update({ status: 'error', last_error: errorMessage(error).slice(0, 500), updated_at: new Date().toISOString() }).eq('participant_id', participantId).eq('kind', 'verification')
      throw error
    }

    return json(request, { accepted: true }, 202)
  } catch (error) {
    const message = errorMessage(error)
    console.error('register failed', message)
    return json(request, { message: 'Non è stato possibile elaborare la richiesta. Controlla i dati o riprova più tardi.' }, 500)
  }
})
