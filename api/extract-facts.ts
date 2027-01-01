// Server function: POST /api/extract-facts
// Accepts { transcript } and returns { facts: string[] }.
// Pulls atomic, verifiable factual claims out of a discussion-group transcript.

import { json, refuseOtherSites } from './_lib/guard.js'

const ANTHROPIC_URL   = 'https://api.anthropic.com/v1/messages'
const ANTHROPIC_MODEL = 'claude-sonnet-4-6'
const MAX_TRANSCRIPT  = 200_000

export async function POST(req: Request): Promise<Response> {
  const refusal = refuseOtherSites(req)
  if (refusal) return refusal

  let body: any
  try { body = await req.json() }
  catch { return json({ error: 'Invalid JSON' }, { status: 400 }) }

  const transcript: string = (body?.transcript ?? '').toString()
  if (!transcript || transcript.length < 50) {
    return json({ error: 'Transcript is too short.' }, { status: 400 })
  }
  if (transcript.length > MAX_TRANSCRIPT) {
    return json({ error: `Transcript is too long (${transcript.length} chars). Trim it under ${MAX_TRANSCRIPT}.` }, { status: 413 })
  }

  const apiKey = process.env.ANTHROPIC_API_KEY
  if (!apiKey) return json({ error: 'ANTHROPIC_API_KEY is not set in Vercel.' }, { status: 500 })

  const systemPrompt =
    "You extract verifiable factual claims from a discussion-group transcript.\n\n" +
    "A \"fact\" here is a specific, checkable claim about the world -- something that " +
    "could in principle be looked up and shown to be true or false. Examples:\n" +
    "  - \"The Battle of Hastings was in 1066.\"\n" +
    "  - \"Lincoln signed the Emancipation Proclamation in 1863.\"\n" +
    "  - \"Coffee contains caffeine.\"\n\n" +
    "NOT facts (skip these):\n" +
    "  - Pure opinions or aesthetic judgments (\"this is beautiful\")\n" +
    "  - Questions (\"what if...\")\n" +
    "  - Hedged statements (\"maybe X is true\")\n" +
    "  - Statements about the speaker's own feelings (\"I think\", \"I love\")\n" +
    "  - Pure storytelling without factual claims\n\n" +
    "Break compound statements into atomic claims (one fact per item). State each " +
    "fact in clear, declarative prose -- not as a quote. If the transcript contains " +
    "no checkable factual claims, return an empty array.\n\n" +
    "Respond with ONLY valid JSON in this exact shape (no markdown fence, no prose):\n" +
    "{\n  \"facts\": [\"Statement 1.\", \"Statement 2.\"]\n}"

  let aRes: Response
  try {
    aRes = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'content-type':       'application/json',
        'x-api-key':          apiKey,
        'anthropic-version':  '2023-06-01'
      },
      body: JSON.stringify({
        model: ANTHROPIC_MODEL,
        max_tokens: 4096,
        system: systemPrompt,
        messages: [{ role: 'user', content: `Transcript:\n${transcript}` }]
      })
    })
  } catch (e) {
    return json({ error: `Failed to reach Anthropic: ${(e as Error).message}` }, { status: 502 })
  }

  if (!aRes.ok) {
    const txt = await aRes.text()
    return json({ error: `Anthropic returned ${aRes.status}: ${txt}` }, { status: 502 })
  }

  const data = await aRes.json()
  const text: string = (data?.content ?? [])
    .filter((b: any) => b?.type === 'text')
    .map((b: any) => b.text)
    .join('\n')
    .trim()

  // Pull JSON out even if Claude wraps it in markdown.
  let parsed: any
  try {
    const m = text.match(/\{[\s\S]*\}/)
    parsed = JSON.parse(m ? m[0] : text)
  } catch {
    return json({ error: `Could not parse Claude response: ${text.slice(0, 300)}` }, { status: 502 })
  }

  const facts: string[] = Array.isArray(parsed?.facts)
    ? parsed.facts.filter((f: any) => typeof f === 'string' && f.trim()).map((f: string) => f.trim())
    : []

  return json({ facts })
}
