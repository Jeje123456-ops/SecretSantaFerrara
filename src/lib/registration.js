export function normalizePhone(value) {
  const phone = String(value ?? '').trim().replace(/[\s().-]/g, '')
  if (!/^\+[1-9]\d{7,14}$/.test(phone)) {
    throw new Error('Inserisci il numero in formato internazionale, per esempio +39 333 1234567.')
  }
  return phone
}

export function normalizePersonalEmail(value) {
  const email = String(value ?? '').trim().toLowerCase()
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error('Inserisci un indirizzo email valido.')
  }
  return email
}
