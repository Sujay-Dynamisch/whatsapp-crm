import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { runAssistant } from '@/lib/ai/assistant/assistant'
import { AiError, type ChatMessage } from '@/lib/ai/types'

export const maxDuration = 60

const MAX_TURNS = 20
const MAX_CHARS = 30_000

/**
 * POST /api/ai/assistant  (admin+)
 * The ChatGPT-style Assistant in Agents → Playground. Answers questions
 * about the account's own data through read-only tools (lib/ai/assistant),
 * can ask a clarifying question, and returns tables / number cards.
 * Body: { messages: [{role, content}], tzOffset: Date#getTimezoneOffset() }
 */
export async function POST(request: Request) {
  try {
    const { supabase, accountId, userId } = await requireRole('admin')

    const limit = checkRateLimit(`ai-assistant:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const messages: ChatMessage[] = (Array.isArray(body?.messages) ? body.messages : [])
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' || (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS)
      .map((m: ChatMessage) => ({ role: m.role, content: m.content.slice(0, MAX_CHARS) }))
    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      return NextResponse.json({ error: 'Type a question first' }, { status: 400 })
    }
    const tz = Number(body?.tzOffset)
    const tzOffsetMin = Number.isFinite(tz) && Math.abs(tz) <= 14 * 60 ? Math.round(tz) : -330

    const config = await loadAiConfig(supabase, accountId, { requireActive: false }).catch(() => null)
    if (!config) {
      return NextResponse.json({ error: 'Set up your AI agent first (Setup tab).', code: 'ai_not_configured' }, { status: 400 })
    }

    const reply = await runAssistant({ config, ctx: { db: supabaseAdmin(), accountId, tzOffsetMin }, messages })
    return NextResponse.json(reply)
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
