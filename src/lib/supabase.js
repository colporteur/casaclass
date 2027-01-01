// The one database client every page shares.
//
// The name is historical: the app moved from Supabase to Neon in January 2027.
// Neon's Supabase-compatible client gives the same `.from()` queries, so the
// pages did not have to change. There are no logins: anyone with the link can
// read and edit, the same as before.
import { createClient } from '@neon/neon-js/supabase'

const DATA_API_URL =
  import.meta.env.VITE_NEON_DATA_API_URL ||
  'https://ep-rapid-river-aday6dh4.apirest.c-2.us-east-1.aws.neon.tech/neondb/rest/v1'

// Visitors get a short-lived anonymous pass from this address. It goes through
// this site's own address (see the rewrite in vercel.json).
const AUTH_URL = `${window.location.origin}/neon-auth`

// After any save, look for changes right away so the page shows them.
async function fetchAndNotice(input, init) {
  const res = await fetch(input, init)
  const method = (init?.method || input?.method || 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD' && res.ok) checkSoon()
  return res
}

const client = createClient({
  auth: { url: AUTH_URL, allowAnonymous: true },
  dataApi: { url: DATA_API_URL, options: { global: { fetch: fetchAndNotice } } }
})

// ---------------------------------------------------------------------------
// Seeing other people's edits.
//
// Supabase pushed changes to the browser. Here the page asks one small
// question ("has any table changed?") every 15 seconds while it is on screen,
// and reloads only the tables that did. It stops when the tab is hidden, so
// the database can sleep and cost nothing.
// ---------------------------------------------------------------------------
const POLL_MS = 15000
const listeners = new Set()          // { table, callback }
let versions = null                  // table name -> version last seen
let timer = null
let checking = false
let again = false

async function checkForChanges() {
  if (checking) { again = true; return }
  checking = true
  try {
    const { data, error } = await client.from('table_versions').select('table_name, version')
    if (!error && data) {
      const next = Object.fromEntries(data.map(r => [r.table_name, r.version]))
      const before = versions
      versions = next
      if (before) {
        const changed = new Set(Object.keys(next).filter(t => next[t] !== before[t]))
        for (const l of [...listeners]) if (changed.has(l.table)) l.callback()
      }
    }
  } finally {
    checking = false
    if (again) { again = false; checkForChanges() }
  }
}

function checkSoon() {
  if (listeners.size) setTimeout(checkForChanges, 50)
}

function updateTimer() {
  const shouldRun = listeners.size > 0 && document.visibilityState === 'visible'
  if (shouldRun && !timer) {
    checkForChanges()
    timer = setInterval(checkForChanges, POLL_MS)
  } else if (!shouldRun && timer) {
    clearInterval(timer)
    timer = null
  }
}
document.addEventListener('visibilitychange', updateTimer)

// Same shape as Supabase's channel API, as far as this app uses it.
function channel() {
  const mine = []
  const api = {
    on(_kind, opts, callback) { mine.push({ table: opts.table, callback }); return api },
    subscribe() { mine.forEach(l => listeners.add(l)); updateTimer(); return api },
    unsubscribe() { mine.forEach(l => listeners.delete(l)); updateTimer() }
  }
  return api
}

export const supabase = Object.assign(client, {
  channel,
  removeChannel: (ch) => ch.unsubscribe()
})

// Server functions (see the api folder). They run on this same site.
export const SUMMARIZE_FUNCTION_URL = '/api/summarize'
export const EXTRACT_FACTS_URL      = '/api/extract-facts'
export const VERIFY_FACTS_URL       = '/api/verify-facts'
export const ANALYZE_DISTORTION_URL = '/api/analyze-distortion'
export const DETECT_FALLACIES_URL   = '/api/detect-fallacies'
export const ASSESS_EVIDENCE_URL    = '/api/assess-evidence'
export const CHECK_CONSISTENCY_URL  = '/api/check-consistency'
export const ASSESS_STEELMAN_URL    = '/api/assess-steelman'
