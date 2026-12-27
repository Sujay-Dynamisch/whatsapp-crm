import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { runAssistant } from '@/lib/ai/assistant/assistant'
import {
  CALLER_DAILY_MESSAGES,
  getPlaygroundAccess,
  giveBackMessage,
  limitReachedBody,
  messagesLeft,
  spendMessage,
} from '@/lib/ai/assistant/access'
import { AiError, type ChatMessage } from '@/lib/ai/types'

// Up to three model calls (plan, answer, one more look).
export const maxDuration = 120

const MAX_TURNS = 20
const MAX_CHARS = 30_000

/**
 * GET /api/ai/assistant — what the signed-in member may do in the
 * Playground: { scope: 'admin' | 'caller' | 'member', limit, left }.
 * (limit / left are null when not limited.)
 */
export async function GET() {
  try {
    const a = await getPlaygroundAccess()
    if (a.scope !== 'caller') return NextResponse.json({ scope: a.scope, limit: null, left: null })
    return NextResponse.json({ scope: a.scope, limit: CALLER_DAILY_MESSAGES, left: await messagesLeft(a.accountId, a.userId) })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/**
 * POST /api/ai/assistant  (admins; callers limited to their own leads and
 * 10 messages a day). The ChatGPT-style Assistant in Agents → Playground:
 * answers through read-only tools (lib/ai/assistant), can ask a clarifying
 * question, and returns tables / number cards.
 * Body: { messages: [{role, content}], tzOffset: Date#getTimezoneOffset() }
 */
export async function POST(request: Request) {
  try {
    const a = await getPlaygroundAccess()
    if (a.scope === 'member') {
      return NextResponse.json({ error: 'The Assistant is for admins and callers', code: 'no_access' }, { status: 403 })
    }

    const limit = checkRateLimit(`ai-assistant:${a.userId}`, RATE_LIMITS.aiDraft)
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

    const db = supabaseAdmin()
    const config = await loadAiConfig(db, a.accountId, { requireActive: false }).catch(() => null)
    if (!config) {
      return NextResponse.json({ error: 'The AI agent is not set up yet — ask an admin.', code: 'ai_not_configured' }, { status: 400 })
    }

    let left: number | null = null
    if (a.scope === 'caller') {
      left = await spendMessage(a.accountId, a.userId, db)
      if (left < 0) return NextResponse.json({ ...limitReachedBody, left: 0 }, { status: 429 })
    }

    try {
      const reply = await runAssistant({
        config,
        ctx: { db, accountId: a.accountId, tzOffsetMin, callerId: a.scope === 'caller' ? a.userId : undefined },
        messages,
      })
      return NextResponse.json({ ...reply, left })
    } catch (err) {
      if (a.scope === 'caller') await giveBackMessage(a.accountId, a.userId, db)
      throw err
    }
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json({ error: err.message, code: err.code }, { status: err.status })
    }
    return toErrorResponse(err)
  }
}
