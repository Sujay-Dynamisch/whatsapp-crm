import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { supabaseAdmin } from '@/lib/ai/admin-client'
import { getPlaygroundAccess, requireBotTester } from '@/lib/ai/assistant/access'
import { chatPrefix, dropFiles, isUuid, ownChat, readFile, readMessages, saveDraftResult, tablePath, type ChatRow } from '@/lib/ai/chats/store'

type Params = { params: Promise<{ id: string }> }

/** The chat of the signed-in member; anybody else's is "not found". */
async function mine(params: Params['params']): Promise<ChatRow | null> {
  const a = await getPlaygroundAccess()
  requireBotTester(a)
  return ownChat(a.supabase, a, (await params).id)
}
const notFound = () => NextResponse.json({ error: 'This chat no longer exists' }, { status: 404 })

/**
 * GET /api/ai/chats/[id]?before=<seq>          — 30 messages, oldest first
 * GET /api/ai/chats/[id]?table=<messageId>&i=0 — every row of a long table
 */
export async function GET(request: Request, { params }: Params) {
  try {
    const chat = await mine(params)
    if (!chat) return notFound()
    const p = new URL(request.url).searchParams
    const table = p.get('table')
    if (table) {
      const i = Number(p.get('i'))
      if (!isUuid(table) || !Number.isInteger(i) || i < 0 || i > 20) return NextResponse.json({ error: 'Invalid table' }, { status: 400 })
      return NextResponse.json({ rows: await readFile<unknown[]>(supabaseAdmin(), tablePath(chat, table, i)) })
    }
    const { messages, hasMore } = await readMessages(supabaseAdmin(), chat, Number(p.get('before')) || null)
    return NextResponse.json({ chat: { id: chat.id, title: chat.title, mode: chat.mode, updated_at: chat.updated_at }, messages, hasMore, now: new Date().toISOString() })
  } catch (err) {
    return toErrorResponse(err)
  }
}

/** PATCH { title } renames; PATCH { card: { messageId, index, result } } records what happened to a message card. */
export async function PATCH(request: Request, { params }: Params) {
  try {
    const chat = await mine(params)
    if (!chat) return notFound()
    const body = await request.json().catch(() => null)
    if (body?.card) {
      const ok = await saveDraftResult(supabaseAdmin(), chat, body.card.messageId, body.card.index, body.card.result ?? null)
      return ok ? NextResponse.json({ ok: true }) : notFound()
    }
    const title = typeof body?.title === 'string' ? body.title.replace(/\s+/g, ' ').trim().slice(0, 100) : ''
    if (!title) return NextResponse.json({ error: 'Type a name' }, { status: 400 })
    const { error } = await supabaseAdmin().from('ai_chats').update({ title }).eq('id', chat.id)
    if (error) throw error
    return NextResponse.json({ title })
  } catch (err) {
    return toErrorResponse(err)
  }
}

export async function DELETE(_request: Request, { params }: Params) {
  try {
    const chat = await mine(params)
    if (!chat) return notFound()
    const db = supabaseAdmin()
    const { error } = await db.from('ai_chats').delete().eq('id', chat.id)
    if (error) throw error
    // The nightly clean-up tries again if this fails.
    await dropFiles(db, chatPrefix(chat)).catch((e) => console.warn('[ai chats]', e.message))
    return NextResponse.json({ ok: true })
  } catch (err) {
    return toErrorResponse(err)
  }
}
