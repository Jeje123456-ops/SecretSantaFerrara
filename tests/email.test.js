import test from 'node:test'
import assert from 'node:assert/strict'
import { approvalRequestEmail, confirmationEmail, revealEmail } from '../supabase/functions/_shared/email.ts'

const participant = {
  id: 'participant-id',
  first_name: 'Ada',
  last_name: 'Lovelace',
  email: 'ada@example.it',
  phone: '+393331234567',
  course: 'SERALE',
  created_at: '2026-12-18T12:00:00.000Z',
}

test('la notifica admin contiene recapiti e date senza richiedere verifica SMS', () => {
  const mail = approvalRequestEmail({ ...participant, first_name: 'Ada <script>' })
  assert.match(mail.subject, /Ada <script>/)
  assert.match(mail.html, /Ada &lt;script&gt;/)
  assert.match(mail.html, /ada@example\.it/)
  assert.match(mail.html, /\+393331234567/)
  assert.match(mail.html, /Telefono/)
  assert.doesNotMatch(mail.html, /Verifica SMS|telefono verificato/i)
  assert.match(mail.html, /Turno frequentato.*Serale/)
  assert.match(mail.text, /Turno frequentato: Serale/)
  assert.match(mail.text, /2026/)
})

test('l’email di approvazione annuncia il secondo messaggio senza assegnare un destinatario', () => {
  const mail = confirmationEmail(participant)
  assert.match(mail.html, /approvata/)
  assert.match(mail.html, /seconda email/)
  assert.doesNotMatch(mail.html, /destinatario|reveal\?token=/i)
  assert.match(mail.text, /link personale/)
  assert.match(mail.text, /lunedì 21 dicembre 2026/)
  assert.match(mail.text, /martedì pomeriggio/)
})

test('l’email di approvazione mantiene le istruzioni di consegna del Diurno', () => {
  const mail = confirmationEmail({ ...participant, course: 'DIURNO' })
  assert.match(mail.html, /entro martedì mattina/)
  assert.match(mail.html, /Assemblea d’Istituto, dopo la prima ora/)
  assert.match(mail.text, /entro martedì mattina/)
  assert.match(mail.text, /Assemblea d’Istituto, dopo la prima ora/)
})

test('l’email dell’estrazione include il link personale richiesto', () => {
  const mail = revealEmail(participant, 'https://example.it/#/reveal?token=segreto')
  assert.match(mail.html, /reveal\?token=segreto/)
  assert.match(mail.text, /token=segreto/)
})
