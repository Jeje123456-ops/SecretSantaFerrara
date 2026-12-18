function randomInt(max) {
  if (!Number.isInteger(max) || max < 1 || max > 0x1_0000_0000) throw new RangeError('Limite casuale non valido')
  const limit = Math.floor(0x1_0000_0000 / max) * max
  const word = new Uint32Array(1)
  let value
  do {
    crypto.getRandomValues(word)
    value = word[0]
  } while (value >= limit)
  return value % max
}

export function oneCycleDerangement(participantIds) {
  if (!Array.isArray(participantIds) || participantIds.length < 2) throw new Error('Servono almeno due partecipanti')
  if (new Set(participantIds).size !== participantIds.length) throw new Error('I partecipanti devono essere univoci')
  const shuffled = [...participantIds]
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = randomInt(i + 1)
    ;[shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]
  }
  return shuffled.map((giver, index) => ({ giver_id: giver, receiver_id: shuffled[(index + 1) % shuffled.length] }))
}

export function oneCycleDerangementsByCourse(participants) {
  if (!Array.isArray(participants)) throw new TypeError('Partecipanti non validi')
  const groups = new Map()
  for (const person of participants) {
    if (!person || typeof person.id !== 'string' || !person.id) throw new Error('Ogni partecipante deve avere un identificativo')
    const course = person.course
    if (!['DIURNO', 'SERALE'].includes(course)) throw new Error('Assegna Diurno o Serale a ogni partecipante approvato prima dell’estrazione')
    const group = groups.get(course) || []
    group.push(person.id)
    groups.set(course, group)
  }
  return [...groups.entries()].flatMap(([course, ids]) => {
    if (ids.length < 2) throw new Error(`Servono almeno due partecipanti approvati nel turno ${course}`)
    return oneCycleDerangement(ids)
  })
}

export function randomToken(byteLength = 32) {
  const bytes = crypto.getRandomValues(new Uint8Array(byteLength))
  return bytesToBase64Url(bytes)
}

export function bytesToBase64Url(bytes) {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/g, '')
}

function fromBase64Url(value) {
  const normalized = value.replaceAll('-', '+').replaceAll('_', '/')
  const binary = atob(normalized + '='.repeat((4 - normalized.length % 4) % 4))
  return Uint8Array.from(binary, (char) => char.charCodeAt(0))
}

export async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

function encryptionKey() {
  const encoded = Deno.env.get('REVEAL_TOKEN_ENCRYPTION_KEY')
  if (!encoded) throw new Error('Manca la chiave di cifratura dei token')
  const raw = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0))
  if (raw.length !== 32) throw new Error('La chiave token deve contenere 32 byte in base64')
  return crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])
}

export async function encryptToken(token) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const key = await encryptionKey()
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, new TextEncoder().encode(token))
  return { token_ciphertext: bytesToBase64Url(new Uint8Array(encrypted)), token_iv: bytesToBase64Url(iv) }
}

export async function decryptToken(ciphertext, ivText) {
  const key = await encryptionKey()
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromBase64Url(ivText) }, key, fromBase64Url(ciphertext))
  return new TextDecoder().decode(decrypted)
}

export async function hmacHash(value) {
  const secret = Deno.env.get('RATE_LIMIT_SECRET')
  if (!secret) throw new Error('Manca il segreto del rate limit')
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const digest = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}
