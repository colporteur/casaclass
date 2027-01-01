// Passes sign-in requests from /neon-auth/* on to Neon Auth.
//
// Going through this site's own address makes the sign-in cookie a first-party
// one, which phones keep. A plain Vercel rewrite does not work for this: Neon
// refuses requests that carry another site's forwarded-host header. So this
// function makes a fresh request with only the headers Neon needs.
const NEON_AUTH_URL = 'https://ep-rapid-river-aday6dh4.neonauth.c-2.us-east-1.aws.neon.tech/neondb/auth'

const SEND = ['user-agent', 'authorization', 'content-type', 'accept', 'x-neon-client-info']
const RETURN = ['content-type', 'set-auth-jwt', 'set-auth-token', 'location', 'x-neon-ret-request-id']

async function pass(req: Request): Promise<Response> {
  const url = new URL(req.url)
  const path = url.searchParams.get('neonPath') ?? url.pathname.replace(/^\/(api\/)?neon-auth\/?/, '')
  // Only plain sign-in paths such as "get-session" or "sign-in/email-otp".
  if (!/^[\w-]+(\/[\w-]+)*$/.test(path)) {
    return Response.json({ message: 'Not found' }, { status: 404 })
  }
  url.searchParams.delete('neonPath')
  url.searchParams.delete('path')

  const headers = new Headers()
  for (const name of SEND) {
    const value = req.headers.get(name)
    if (value) headers.set(name, value)
  }
  const site = `https://${req.headers.get('x-forwarded-host') ?? req.headers.get('host')}`
  headers.set('origin', req.headers.get('origin') ?? site)
  const cookies = (req.headers.get('cookie') ?? '')
    .split(/;\s*/)
    .filter((c) => c.includes('neon-auth'))
    .join('; ')
  if (cookies) headers.set('cookie', cookies)

  let upstream: Response
  try {
    upstream = await fetch(`${NEON_AUTH_URL}/${path}${url.search}`, {
      method: req.method,
      headers,
      body: req.method === 'GET' ? undefined : await req.text(),
      redirect: 'manual',
    })
  } catch {
    return Response.json({ message: 'Could not reach the sign-in service. Please try again.' }, { status: 502 })
  }

  const out = new Headers({ 'cache-control': 'no-store' })
  for (const name of RETURN) {
    const value = upstream.headers.get(name)
    if (value) out.set(name, value)
  }
  for (const cookie of upstream.headers.getSetCookie()) {
    out.append('set-cookie', cookie
      .replace(/;\s*partitioned/i, '')
      .replace(/;\s*domain=[^;]*/i, '')
      .replace(/;\s*samesite=\w+/i, '; SameSite=Lax'))
  }
  return new Response(upstream.body, { status: upstream.status, headers: out })
}

export const GET = pass
export const POST = pass
