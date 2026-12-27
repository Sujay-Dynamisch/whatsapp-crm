import { NextResponse } from 'next/server'
import { toErrorResponse } from '@/lib/auth/account'
import { getPlaygroundAccess, requireBotTester } from '@/lib/ai/assistant/access'
import { listChats, notSetUp } from '@/lib/ai/chats/store'

/**
 * GET /api/ai/chats?mode=assistant|bot&before=&q= — the signed-in member's
 * own AI chats, newest first (titles only). 404 not_ready before migration 123.
 */
export async function GET(request: Request) {
  try {
    const a = await getPlaygroundAccess()
    requireBotTester(a)
    const p = new URL(request.url).searchParams
    const mode = p.get('mode') === 'bot' ? 'bot' : 'assistant'
    // Read with the member's own rights: the database shows only their chats.
    return NextResponse.json(await listChats(a.supabase, a, mode, { before: p.get('before'), q: p.get('q') }))
  } catch (err) {
    if (notSetUp(err)) return NextResponse.json({ error: 'not_ready' }, { status: 404 })
    return toErrorResponse(err)
  }
}
