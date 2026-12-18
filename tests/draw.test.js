import test from 'node:test'
import assert from 'node:assert/strict'
import { oneCycleDerangement, randomToken } from '../supabase/functions/_shared/draw.js'

test('ogni estrazione è una permutazione senza punti fissi e in un unico ciclo', () => {
  for (let count = 2; count <= 80; count++) {
    const ids = Array.from({ length: count }, (_, index) => `partecipante-${index}`)
    for (let attempt = 0; attempt < 12; attempt++) {
      const pairs = oneCycleDerangement(ids)
      assert.equal(pairs.length, count)
      assert.equal(new Set(pairs.map((pair) => pair.giver_id)).size, count)
      assert.equal(new Set(pairs.map((pair) => pair.receiver_id)).size, count)
      assert.ok(pairs.every((pair) => pair.giver_id !== pair.receiver_id))
      assert.deepEqual(new Set(pairs.map((pair) => pair.giver_id)), new Set(ids))
      assert.deepEqual(new Set(pairs.map((pair) => pair.receiver_id)), new Set(ids))
      const next = new Map(pairs.map((pair) => [pair.giver_id, pair.receiver_id]))
      let cursor = ids[0]
      const visited = new Set([cursor])
      for (let step = 1; step < count; step++) {
        cursor = next.get(cursor)
        assert.ok(!visited.has(cursor))
        visited.add(cursor)
      }
      assert.equal(next.get(cursor), ids[0])
      assert.equal(visited.size, count)
    }
  }
})

test('rifiuta estrazioni impossibili e identificativi duplicati', () => {
  assert.throws(() => oneCycleDerangement([]), /almeno due/)
  assert.throws(() => oneCycleDerangement(['solo']), /almeno due/)
  assert.throws(() => oneCycleDerangement(['a', 'a']), /univoci/)
})

test('genera token personali con formato URL-safe e alta entropia', () => {
  const first = randomToken()
  const second = randomToken()
  assert.match(first, /^[A-Za-z0-9_-]{43}$/)
  assert.notEqual(first, second)
})
