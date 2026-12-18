export function corsHeaders(request: Request) {
  const allowed = Deno.env.get('ALLOWED_ORIGIN') || ''
  const origin = request.headers.get('origin') || ''
  const localOrigin = /^https?:\/\/localhost(:\d+)?$/.test(origin) || /^https?:\/\/127\.0\.0\.1(:\d+)?$/.test(origin)
  const allowOrigin = origin === allowed || localOrigin ? origin : 'null'
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  }
}

export function json(request: Request, body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders(request), 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

export function preflight(request: Request) {
  return request.method === 'OPTIONS' ? new Response('ok', { headers: corsHeaders(request) }) : null
}

export function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Errore imprevisto'
}

export function secureEqual(first: string, second: string) {
  const a = new TextEncoder().encode(first)
  const b = new TextEncoder().encode(second)
  let diff = a.length ^ b.length
  const length = Math.max(a.length, b.length)
  for (let i = 0; i < length; i++) diff |= (a[i] || 0) ^ (b[i] || 0)
  return diff === 0
}
