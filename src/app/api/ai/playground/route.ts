import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getPlaygroundAccess, giveBackMessage, limitReachedBody, requireBotTester, spendMessage } from '@/lib/ai/assistant/access'
import { checkRateLimit, rateLimitResponse, RATE_LIMITS } from '@/lib/rate-limit'
import { loadAiConfig } from '@/lib/ai/config'
import { retrieveKnowledge } from '@/lib/ai/knowledge'
import { generateReply } from '@/lib/ai/generate'
import { buildLiveContext } from '@/lib/ai/live-context'
import { buildSystemPrompt } from '@/lib/ai/defaults'
import { latestUserMessage } from '@/lib/ai/query'
import { dropQuestion, parseQuestion, saveAnswer, saveQuestion } from '@/lib/ai/chats/store'
import { AiError, type ChatMessage } from '@/lib/ai/types'
import { getT } from '@/lib/i18n/translate'

const t = getT('Api')

// Keep the tested transcript bounded, mirroring the live context window.
const MAX_TURNS = 20

/**
 * POST /api/ai/playground  (agent+, and callers: 10 messages a day)
 *
 * Test-chat with the account's agent WITHOUT touching WhatsApp. Runs the
 * exact same path the auto-reply bot uses — knowledge-base retrieval +
 * `auto_reply` system prompt + the configured provider — so what you see
 * here is what a real customer would get. Reads the config even when the
 * master switch is off (requireActive:false) so you can try it before
 * going live. The client sends the running transcript each turn, plus
 * `chat` { id, messageId, text, files } to keep it in the chat history (123).
 */
export async function POST(request: Request) {
  try {
    const access = await getPlaygroundAccess()
    requireBotTester(access)
    const { accountId, userId } = access
    // Callers may have no AI-area rights of their own: read the agent's setup
    // with the service role (same account), and count their daily messages.
    const isCaller = access.scope === 'caller'
    const supabase = isCaller ? supabaseAdmin() : access.supabase

    const limit = checkRateLimit(`ai-playground:${userId}`, RATE_LIMITS.aiDraft)
    if (!limit.success) return rateLimitResponse(limit)

    const body = await request.json().catch(() => null)
    const rawMessages = Array.isArray(body?.messages) ? body.messages : null
    if (!rawMessages) {
      return NextResponse.json({ error: t('ai.messagesRequired') }, { status: 400 })
    }

    const messages: ChatMessage[] = rawMessages
      .filter(
        (m: unknown): m is ChatMessage =>
          !!m &&
          typeof m === 'object' &&
          ((m as ChatMessage).role === 'user' ||
            (m as ChatMessage).role === 'assistant') &&
          typeof (m as ChatMessage).content === 'string' &&
          (m as ChatMessage).content.trim().length > 0,
      )
      .slice(-MAX_TURNS)

    if (messages.length === 0) {
      return NextResponse.json(
        { error: t('ai.sendMessageToTest') },
        { status: 400 },
      )
    }

    const config = await loadAiConfig(supabase, accountId, {
      requireActive: false,
    }).catch((err) => {
      console.error('[ai/playground] loadAiConfig error:', err)
      throw new AiError(t('ai.storedKeyUndecryptable'), {
        code: 'key_decrypt_failed',
        status: 400,
      })
    })
    if (!config) {
      return NextResponse.json(
        {
          error: t('ai.noAgentConfigured'),
          code: 'ai_not_configured',
        },
        { status: 400 },
      )
    }

    let left: number | null = null
    if (isCaller) {
      left = await spendMessage(accountId, userId)
      if (left < 0) return NextResponse.json({ ...limitReachedBody, left: 0 }, { status: 429 })
    }

    const q = parseQuestion(body?.chat, messages[messages.length - 1].content)
    const db = supabaseAdmin()
    const chat = q ? await saveQuestion(db, access, 'bot', q) : null
    try {
    const knowledge = await retrieveKnowledge(
      supabase,
      accountId,
      config,
      latestUserMessage(messages),
    )
    const systemPrompt = buildSystemPrompt({
      userPrompt: config.systemPrompt,
      mode: 'auto_reply',
      knowledge,
      // Schedule + links (no customer in the playground).
      liveContext: await buildLiveContext(supabase, accountId, null),
    })

    const { text, handoff } = await generateReply({ config, systemPrompt, messages })
    const answerId = chat ? await saveAnswer(db, chat, { content: text || '', payload: text || '…', handoff }) : null
    return NextResponse.json({ reply: text, handoff, left, saved: chat ? { chatId: chat.id, title: chat.title, answerId } : null })
    } catch (err) {
      if (isCaller) await giveBackMessage(accountId, userId)
      if (chat && q) await dropQuestion(db, chat, q.messageId)
      throw err
    }
  } catch (err) {
    if (err instanceof AiError) {
      return NextResponse.json(
        { error: err.message, code: err.code },
        { status: err.status },
      )
    }
    return toErrorResponse(err)
  }
}
