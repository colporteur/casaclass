// Casa Class has no logins, so these endpoints are open to anyone using the
// site. This check only turns away calls made from other websites, because
// each call spends money on the Claude key.
export const json = (body: unknown, init: ResponseInit = {}) =>
  Response.json(body, init)

export function refuseOtherSites(req: Request): Response | null {
  const origin = req.headers.get('origin')
  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host')
  try {
    if (origin && new URL(origin).host === host) return null
  } catch { /* fall through */ }
  return json({ error: 'Please use the Casa Class site.' }, { status: 403 })
}
