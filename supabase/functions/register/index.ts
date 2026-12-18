import { errorMessage, json, preflight } from '../_shared/http.ts'
import { hmacHash } from '../_shared/draw.js'
import { isCampaignOpen, serviceClient } from '../_shared/supabase.ts'

const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const phonePattern = /^\+[1-9]\d{7,14}$/

Deno.serve(async (request) => {
  const options = preflight(request)
  if (options) return options
  if (request.method !== 'POST') return json(request, { message: 'Metodo non consentito' }, 405)

  const client = serviceClient()
  try {
    const body = await request.json()
    const first_name = String(body.first_name || '').trim()
    const last_name = String(body.last_name || '').trim()
    const email = String(body.email || '').trim().toLowerCase()
    const phone = String(body.phone || '').trim()
    const course = String(body.course || '').trim().toUpperCase()
    if (first_name.length < 1 || first_name.length > 70 || last_name.length < 1 || last_name.length > 70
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

    const { data, error } = await client.rpc('register_secret_santa_participant', {
      p_first_name: first_name,
      p_last_name: last_name,
      p_email: email,
      p_phone: phone,
      p_course: course,
    })
    if (error) {
      const message = errorMessage(error)
      if (error.code === '23505' || /già associat|already exists|duplicate key/i.test(message)) {
        return json(request, { message: 'Esiste già una richiesta associata a questo telefono o a questa email.' }, 409)
      }
      if (/iscrizioni.*(chiuse|attive)|registration.*closed/i.test(message)) {
        return json(request, { message: 'Le iscrizioni non sono attive o sono concluse.' }, 403)
      }
      console.error('participant registration rejected', message)
      return json(request, { message: 'Non è stato possibile salvare la richiesta. Riprova tra poco.' }, 500)
    }
    return json(request, { accepted: true, status: data?.status || 'PENDING' }, 201)
  } catch (error) {
    console.error('register failed', errorMessage(error))
    return json(request, { message: 'Non è stato possibile completare l’iscrizione. Riprova tra poco.' }, 500)
  }
})
