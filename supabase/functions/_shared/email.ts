export type Participant = {
  id: string
  first_name: string
  last_name: string
  email: string
  phone?: string | null
  phone_verified_at?: string | null
  created_at?: string
  status?: 'PENDING' | 'APPROVED' | 'REJECTED'
  course?: 'DIURNO' | 'SERALE' | null
  wishlist?: string
}

const pine = '#153b2d'
const gold = '#d7bd77'

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]!)
}

function frame(preheader: string, content: string) {
  return `<!doctype html><html lang="it"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="x-apple-disable-message-reformatting"><title>Secret Santa Ferrara</title></head><body style="margin:0;padding:0;background:#f1eee5;font-family:Arial,Helvetica,sans-serif;color:#173b30"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${escapeHtml(preheader)}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f1eee5;padding:30px 12px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="width:100%;max-width:600px;background:#fbf8f1;border:1px solid #e3dccb"><tr><td style="background:${pine};padding:25px 32px;text-align:center"><div style="font-size:11px;font-weight:bold;letter-spacing:3px;color:#f8f2e3">SECRET SANTA</div><div style="font-size:9px;letter-spacing:2px;color:${gold};margin-top:5px">IISS F. FERRARA · PALERMO</div></td></tr><tr><td style="padding:35px 36px 29px">${content}</td></tr><tr><td style="border-top:1px solid #e7e0d1;padding:18px 30px;text-align:center;color:#889287;font-size:10px;line-height:1.6">Una piccola sorpresa, una grande comunità.<br>IISS F. Ferrara · Palermo</td></tr></table></td></tr></table></body></html>`
}

function button(url: string, label: string) {
  return `<table role="presentation" cellspacing="0" cellpadding="0" style="margin:25px auto"><tr><td align="center" bgcolor="#a93536" style="border-radius:4px"><a href="${escapeHtml(url)}" style="display:inline-block;padding:15px 23px;color:#fff;text-decoration:none;font-size:12px;font-weight:bold;letter-spacing:.5px">${escapeHtml(label)}</a></td></tr></table>`
}

function italianDate(value?: string) {
  return value ? new Date(value).toLocaleString('it-IT', { timeZone: 'Europe/Rome' }) : 'Non disponibile'
}

export function approvalRequestEmail(person: Participant) {
  const fullName = `${person.first_name} ${person.last_name}`
  const course = person.course === 'SERALE' ? 'Serale' : person.course === 'DIURNO' ? 'Diurno' : 'Non specificato'
  const verifiedAt = italianDate(person.phone_verified_at)
  const registeredAt = italianDate(person.created_at)
  const subject = `Nuova richiesta Secret Santa · ${fullName}`
  const html = frame('Nuova richiesta di iscrizione da controllare manualmente.', `
    <div style="text-align:center;color:#987b45;font-size:10px;letter-spacing:2px;font-weight:bold">NUOVA RICHIESTA</div>
    <h1 style="font-family:Georgia,serif;font-size:27px;font-weight:normal;line-height:1.25;text-align:center;color:${pine};margin:12px 0 18px">Controlla questa<br><em style="color:#a76c47">iscrizione.</em></h1>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="font-size:13px;line-height:1.8;color:#52675a">
      <tr><td style="padding:7px 0;font-weight:bold">Partecipante</td><td style="padding:7px 0">${escapeHtml(fullName)}</td></tr>
      <tr><td style="padding:7px 0;font-weight:bold">Email personale</td><td style="padding:7px 0">${escapeHtml(person.email)}</td></tr>
      <tr><td style="padding:7px 0;font-weight:bold">Turno frequentato</td><td style="padding:7px 0">${course}</td></tr>
      <tr><td style="padding:7px 0;font-weight:bold">Telefono verificato</td><td style="padding:7px 0">${escapeHtml(person.phone || 'Non disponibile')}</td></tr>
      <tr><td style="padding:7px 0;font-weight:bold">Registrazione</td><td style="padding:7px 0">${escapeHtml(registeredAt)}</td></tr>
      <tr><td style="padding:7px 0;font-weight:bold">Verifica SMS</td><td style="padding:7px 0">Confermata · ${escapeHtml(verifiedAt)}</td></tr>
    </table>
    <p style="font-size:13px;line-height:1.8;color:#68776c;text-align:center;margin-top:22px">Apri il pannello organizzatori per approvare o rifiutare la richiesta.</p>`)
  return { subject, html, text: `Nuova richiesta Secret Santa da controllare. Partecipante: ${fullName}. Email personale: ${person.email}. Turno frequentato: ${course}. Telefono verificato: ${person.phone || 'Non disponibile'}. Registrazione: ${registeredAt}. Verifica SMS confermata: ${verifiedAt}.` }
}

export function confirmationEmail(person: Participant) {
  const isEvening = person.course === 'SERALE'
  const deliveryHtml = isEvening
    ? '<li style="margin:0 0 10px">Consegna il regalo entro lunedì 21 dicembre 2026: i rappresentanti passeranno durante le lezioni serali.</li><li style="margin:0 0 10px">Riceverai il tuo regalo entro martedì pomeriggio.</li>'
    : person.course === 'DIURNO'
    ? '<li style="margin:0 0 10px">Consegna il regalo ai rappresentanti entro martedì mattina.</li><li style="margin:0 0 10px">Riceverai il tuo regalo durante l’Assemblea d’Istituto, dopo la prima ora.</li>'
    : '<li style="margin:0 0 10px">Segui le indicazioni dei rappresentanti per la consegna e il ritiro durante la festa.</li>'
  const deliveryText = isEvening
    ? 'Consegna il regalo entro lunedì 21 dicembre 2026: i rappresentanti passeranno durante le lezioni serali. Riceverai il tuo regalo entro martedì pomeriggio.'
    : person.course === 'DIURNO'
    ? 'Consegna il regalo ai rappresentanti entro martedì mattina. Riceverai il tuo regalo durante l’Assemblea d’Istituto, dopo la prima ora.'
    : 'Segui le indicazioni dei rappresentanti per la consegna e il ritiro durante la festa.'
  const subject = '🎄 La tua iscrizione è approvata · Secret Santa Ferrara'
  const html = frame('La tua iscrizione al Secret Santa Ferrara è stata approvata.', `
    <p style="font-size:15px;color:${pine}">Ciao ${escapeHtml(person.first_name)}!</p>
    <h1 style="font-family:Georgia,serif;font-size:27px;font-weight:normal;line-height:1.25;color:${pine};margin:8px 0 14px">La tua iscrizione è<br><em style="color:#a76c47">approvata!</em></h1>
    <p style="font-size:13px;line-height:1.8;color:#68776c">Grazie per esserti iscritto al Secret Santa dell’IISS F. Ferrara: sei dei nostri! Farai e riceverai un solo regalo nell’estrazione del tuo turno.</p>
    <ol style="padding-left:20px;font-size:12px;line-height:1.75;color:#617166">
      <li style="margin:0 0 10px">Prepara un pensiero con un budget indicativo di 5–10 euro.</li>
      ${deliveryHtml}
      <li style="margin:0 0 10px">Alla chiusura delle iscrizioni riceverai una seconda email con il link personale per scoprire a chi fare il regalo.</li>
    </ol>
    <p style="font-size:13px;color:#a93536;font-weight:bold;text-align:center;margin-top:24px">Per ora non c’è ancora nessun abbinamento: custodisci la sorpresa! 🎄</p>`)
  return { subject, html, text: `Ciao ${person.first_name}! Grazie per esserti iscritto al Secret Santa dell’IISS F. Ferrara: la tua iscrizione è stata approvata. Prepara un pensiero da 5–10 euro. ${deliveryText} Alla chiusura riceverai una seconda email con un link personale per scoprire a chi fare il regalo. Per ora non c’è ancora nessun abbinamento.` }
}

export function revealEmail(person: Participant, revealUrl: string) {
  const subject = '🎁 Il tuo Secret Santa ti aspetta!'
  const html = frame('Le iscrizioni sono terminate. Scopri il tuo destinatario.', `
    <div style="text-align:center;color:#987b45;font-size:10px;letter-spacing:2px;font-weight:bold">È ARRIVATO IL MOMENTO</div>
    <h1 style="font-family:Georgia,serif;font-size:29px;font-weight:normal;line-height:1.25;text-align:center;color:${pine};margin:13px 0 15px">Il tuo Secret Santa<br><em style="color:#a76c47">ti aspetta.</em></h1>
    <p style="font-size:13px;line-height:1.8;color:#68776c;text-align:center">Ciao ${escapeHtml(person.first_name)}! Le iscrizioni al Secret Santa Ferrara sono ufficialmente terminate. È arrivato il momento di scoprire chi riceverà il tuo regalo.</p>
    ${button(revealUrl, '🎲  SCOPRI IL TUO DESTINATARIO')}
    <p style="font-size:11px;line-height:1.7;color:#788479;text-align:center">Il link è personale e ti mostrerà sempre la stessa persona. Non inoltrarlo e custodisci il segreto!</p>`)
  return { subject, html, text: `Ciao ${person.first_name}! Le iscrizioni sono terminate. Scopri il destinatario del tuo regalo aprendo questo link personale: ${revealUrl}. Mantieni il segreto!` }
}

export async function sendEmail(to: string, subject: string, html: string, text: string, idempotencyKey: string) {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('EMAIL_FROM')
  if (!apiKey || !from) throw new Error('Configurazione Resend incompleta')
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ from, to: [to], subject, html, text }),
  })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`Resend ${response.status}: ${result?.message || result?.name || 'invio non riuscito'}`)
  return String(result.id || '')
}

export function appBaseUrl() {
  const value = Deno.env.get('APP_BASE_URL')
  if (!value) throw new Error('Manca APP_BASE_URL')
  return value.replace(/\/$/, '')
}
