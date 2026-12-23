import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getPlaygroundAccess, limitReachedBody, messagesLeft, requireBotTester } from '@/lib/ai/assistant/access'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { readUploadedFile } from '@/lib/ai/vision'
import { loadLanguageSettings, resolveTranscriber } from '@/lib/language/inbound'
import { transcribeAudio } from '@/lib/language/transcribe'

export const maxDuration = 60

/** Vercel request bodies are capped at 4.5 MB. */
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024
const MAX_TEXT = 20_000

type Kind = 'image' | 'pdf' | 'text' | 'audio'

function kindOf(file: File): Kind | null {
  const type = (file.type || '').toLowerCase()
  const name = file.name.toLowerCase()
  if (type.startsWith('image/')) return 'image'
  if (type === 'application/pdf' || name.endsWith('.pdf')) return 'pdf'
  if (type.startsWith('audio/') || /\.(ogg|opus|mp3|m4a|wav|webm)$/.test(name)) return 'audio'
  if (type.startsWith('text/') || type === 'application/json' || /\.(txt|csv|md|json|tsv)$/.test(name)) return 'text'
  return null
}

/**
 * POST /api/ai/playground/upload  (agent+ and callers), multipart "file".
 * Turns a file into text for the Playground: text files are read as-is,
 * images / PDFs are read by the account's OpenAI model, voice is
 * transcribed (same Whisper setup as the inbox). Nothing is stored.
 * Returns { kind, name, text }.
 */
export async function POST(request: Request) {
  try {
    const access = await getPlaygroundAccess()
    requireBotTester(access)
    const { accountId, userId } = access
    const isCaller = access.scope === 'caller'
    // Reading a file costs AI too: callers need messages left today.
    if (isCaller && (await messagesLeft(accountId, userId)) <= 0) {
      return NextResponse.json({ ...limitReachedBody, left: 0 }, { status: 429 })
    }
    const supabase = isCaller ? supabaseAdmin() : access.supabase
    const limit = checkRateLimit(`ai-upload:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const form = await request.formData().catch(() => null)
    const file = form?.get('file')
    if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a file' }, { status: 400 })
    if (file.size > MAX_UPLOAD_BYTES) return NextResponse.json({ error: 'Files can be up to 4 MB' }, { status: 413 })
    const kind = kindOf(file)
    if (!kind) return NextResponse.json({ error: 'Use an image, PDF, text/CSV file or a voice note' }, { status: 415 })

    const buf = Buffer.from(await file.arrayBuffer())
    if (kind === 'text') {
      return NextResponse.json({ kind, name: file.name, text: buf.toString('utf8').slice(0, MAX_TEXT) })
    }

    const config = await loadAiConfig(supabase, accountId, { requireActive: false }).catch(() => null)

    if (kind === 'audio') {
      const transcriber = resolveTranscriber(await loadLanguageSettings(supabase, accountId), config)
      if (!transcriber) {
        return NextResponse.json({ error: 'Voice needs an OpenAI or Groq key (AI agent or Settings → Language)' }, { status: 400 })
      }
      const text = await transcribeAudio({ ...transcriber, audio: buf, mimeType: file.type || 'audio/webm' }).catch((e) => {
        console.error('[ai/upload] transcription failed:', e instanceof Error ? e.message : e)
        return null
      })
      if (!text) return NextResponse.json({ error: 'Could not understand the voice note' }, { status: 422 })
      return NextResponse.json({ kind, name: file.name, text })
    }

    if (!config) return NextResponse.json({ error: 'Set up your AI agent first (Setup tab).' }, { status: 400 })
    const mime = kind === 'pdf' ? 'application/pdf' : file.type || 'image/png'
    const text = await readUploadedFile(config, kind, `data:${mime};base64,${buf.toString('base64')}`, file.name)
    if (!text) {
      return NextResponse.json(
        { error: `Reading ${kind === 'pdf' ? 'PDFs' : 'images'} needs an OpenAI model (main or backup) in your AI agent` },
        { status: 400 },
      )
    }
    return NextResponse.json({ kind, name: file.name, text })
  } catch (err) {
    return toErrorResponse(err)
  }
}
