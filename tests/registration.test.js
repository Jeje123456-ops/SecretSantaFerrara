import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizePhone, normalizePersonalEmail } from '../src/lib/registration.js'

test('normalizza i numeri internazionali e rifiuta numeri ambigui', () => {
  assert.equal(normalizePhone('+39 (333) 123-4567'), '+393331234567')
  assert.equal(normalizePhone('+1 202 555 0100'), '+12025550100')
  assert.throws(() => normalizePhone('3331234567'), /formato internazionale/)
  assert.throws(() => normalizePhone('+012345678'), /formato internazionale/)
})

test('normalizza e valida l’email personale', () => {
  assert.equal(normalizePersonalEmail('  Nome@Example.COM  '), 'nome@example.com')
  assert.throws(() => normalizePersonalEmail('non-valida'), /indirizzo email valido/)
})
