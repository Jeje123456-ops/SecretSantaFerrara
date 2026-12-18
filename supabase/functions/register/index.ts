import { createClient } from 'npm:@supabase/supabase-js@2'
import { errorMessage, json, preflight } from '../_shared/http.ts'
import { hmacHash, randomToken } from '../_shared/draw.js'
import { isCampaignOpen, serviceClient } from '../_shared/supabase.ts'

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const phonePattern = /^\+[1-9]\d{7,14}$/

async function findAuthUserByPhone(client: ReturnType<typeof serviceClient>, phone: string) {
  for (let page = 1; page <= 100; page++) {
    const { data, error } = await client.auth.admin.listUsers({ page, perPage: 1000 })
    if (error) throw error
    const match = data.users.find((user) => user.phone === phone)
    if (match) return match
    if (data.users.length < 1000) return null
  }
  throw new Error('Impossibile completare il controllo del numero')
}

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
    const phone = String(body.phone || '').trim()
    const course = String(body.course || '').trim().toUpperCase()
    if (firstName.length < 1 || firstName.length > 70 || lastName.length < 1 || lastName.length > 70
      || email.length > 254 || !emailPattern.test(email) || !phonePattern.test(phone) || !['DIURNO', 'SERALE'].includes(course)) {
      return json(request, { message: 'Controlla nome, cognome, email personale, telefono e turno frequentato.' }, 400)
    }
    if (!await isCampaignOpen(client)) return json(request, { message: 'Le iscrizioni non sono attive o sono concluse.' }, 403)

    const sourceIp = request.headers.get('cf-connecting-ip') || request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown-ip'
    const [phoneHash, ipHash] = await Promise.all([hmacHash(`phone:${phone}`), hmacHash(`ip:${sourceIp}`)])
    const { data: permitted, error: limitError } = await client.rpc('consume_registration_attempt', {
      p_email_hash: phoneHash,
      p_ip_hash: ipHash,
    })
    if (limitError) throw limitError
    if (!permitted) return json(request, { message: 'Hai effettuato troppi tentativi. Riprova tra un’ora.' }, 429)

    const [{ data: samePhone, error: phoneError }, { data: sameEmail, error: emailError }] = await Promise.all([
      client.from('participants').select('id').eq('phone', phone).maybeSingle(),
      client.from('participants').select('id').eq('email', email).maybeSingle(),
    ])
    if (phoneError) throw phoneError
    if (emailError) throw emailError
    if (samePhone || sameEmail) return json(request, { message: 'Esiste già una richiesta associata a questo telefono o a questa email.' }, 409)

    const existingAuthUser = await findAuthUserByPhone(client, phone)
    const captchaToken = String(body.captchaToken || '').trim()
    if (captchaToken.length > 4096) return json(request, { message: 'Controllo anti-robot non valido.' }, 400)
    let otpOptions: { shouldCreateUser: boolean; data?: Record<string, unknown>; captchaToken?: string }
    if (existingAuthUser) {
      const metadata = existingAuthUser.user_metadata || {}
      const intentToken = String(metadata.registration_intent || '')
      const { data: existingIntent, error: intentLookupError } = intentToken
        ? await client.from('registration_intents').select('email,phone,first_name,last_name,course,consumed_at').eq('intent_token', intentToken).maybeSingle()
        : { data: null, error: null }
      if (intentLookupError) throw intentLookupError
      const sameRequest = existingAuthUser.phone_confirmed_at == null
        && metadata.secret_santa_registration === true
        && Boolean(existingIntent?.consumed_at)
        && existingIntent?.phone === phone
        && existingIntent?.first_name === firstName
        && existingIntent?.last_name === lastName
        && existingIntent?.course === course
        && existingIntent?.email === email
      if (existingAuthUser.phone_confirmed_at != null || metadata.secret_santa_registration !== true) {
        return json(request, { message: 'Questo numero non può essere usato per una nuova richiesta.' }, 409)
      }
      if (sameRequest) {
        const { error: extendError } = await client.from('registration_intents').update({ expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString() }).eq('intent_token', intentToken)
        if (extendError) throw extendError
      } else {
        const replacementIntent = randomToken()
        const { error: intentError } = await client.from('registration_intents').insert({
          intent_token: replacementIntent,
          email,
          phone,
          first_name: firstName,
          last_name: lastName,
          course,
          consumed_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
        })
        if (intentError) throw intentError
        const { error: updateError } = await client.auth.admin.updateUserById(existingAuthUser.id, {
          user_metadata: { secret_santa_registration: true, registration_intent: replacementIntent },
        })
        if (updateError) throw updateError
      }
      otpOptions = { shouldCreateUser: false, ...(captchaToken ? { captchaToken } : {}) }
    } else {
      const intent = randomToken()
      const { error: intentError } = await client.from('registration_intents').insert({
        intent_token: intent,
        email,
        phone,
        first_name: firstName,
        last_name: lastName,
        course,
        expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      })
      if (intentError) throw intentError
      otpOptions = {
        shouldCreateUser: true,
        data: {
          first_name: firstName,
          last_name: lastName,
          course,
          personal_email: email,
          secret_santa_registration: true,
          registration_intent: intent,
        },
        ...(captchaToken ? { captchaToken } : {}),
      }
    }

    const url = Deno.env.get('SUPABASE_URL') || ''
    const anonKey = Deno.env.get('SUPABASE_ANON_KEY') || ''
    if (!url || !anonKey) throw new Error('Configurazione pubblica Supabase mancante nella funzione')
    const authClient = createClient(url, anonKey, { auth: { persistSession: false, autoRefreshToken: false } })
    const { error: otpError } = await authClient.auth.signInWithOtp({ phone, options: otpOptions })
    if (otpError) {
      console.error('phone OTP provider failed', otpError.message)
      const providerMissing = /provider|sms|twilio|messagebird|vonage|textlocal/i.test(otpError.message)
      const captchaInvalid = /captcha/i.test(otpError.message)
      return json(request, {
        message: providerMissing
          ? 'L’invio SMS non è ancora configurato in Supabase. Attiva un provider SMS e riprova.'
          : captchaInvalid
          ? 'Il controllo anti-robot è scaduto. Completalo di nuovo e riprova.'
          : 'Non è stato possibile inviare il codice SMS. Riprova tra poco.',
      }, providerMissing ? 503 : captchaInvalid ? 400 : 502)
    }
    return json(request, { accepted: true, otpSent: true }, 202)
  } catch (error) {
    console.error('register failed', errorMessage(error))
    return json(request, { message: 'Non è stato possibile elaborare la richiesta. Controlla i dati o riprova più tardi.' }, 500)
  }
})
