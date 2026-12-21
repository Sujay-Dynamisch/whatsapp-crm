import { NextResponse } from 'next/server'
import { requireRole, toErrorResponse } from '@/lib/auth/account'
import { AI_PROVIDER_INFO, isAiProvider } from '@/lib/ai/providers/registry'
import { primaryIsDown, type StatusRow } from '@/lib/ai/model-status'

const label = (p: string | null | undefined) => (p && isAiProvider(p) ? AI_PROVIDER_INFO[p].label : p ?? '')

/**
 * GET /api/ai/status (admin+) — which model is answering now, the main
 * model's daily quota left (from its rate-limit headers, migration 120),
 * and how many replies each model sent in the last 24 hours.
 */
export async function GET() {
  try {
    const { supabase, accountId } = await requireRole('admin')
    const since = new Date(Date.now() - 24 * 3_600_000).toISOString()
    const [cfgRes, statusRes, usageRes] = await Promise.all([
      supabase
        .from('ai_configs')
        .select('provider, model, fallback_enabled, fallback_provider, fallback_model, fallback_api_key')
        .eq('account_id', accountId)
        .maybeSingle(),
      supabase.from('ai_provider_status').select('*').eq('account_id', accountId),
      supabase
        .from('ai_usage_log')
        .select('provider, model, created_at')
        .eq('account_id', accountId)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(2000),
    ])
    const cfg = cfgRes.data as {
      provider: string; model: string; fallback_enabled: boolean | null
      fallback_provider: string | null; fallback_model: string | null; fallback_api_key: string | null
    } | null
    if (!cfg) return NextResponse.json({ configured: false })

    // Table missing (migration 120 not applied yet) → show without quota.
    const rows = (statusRes.error ? [] : statusRes.data ?? []) as StatusRow[]
    const find = (p: string | null, m: string | null) => rows.find((r) => r.provider === p && r.model === m) ?? null
    const usage = (usageRes.data ?? []) as { provider: string; model: string; created_at: string }[]
    const count = (p: string | null, m: string | null) => usage.filter((u) => u.provider === p && u.model === m).length

    const hasFallback = !!(cfg.fallback_enabled && cfg.fallback_provider && cfg.fallback_model && cfg.fallback_api_key)
    const primaryStatus = find(cfg.provider, cfg.model)
    const down = primaryIsDown(primaryStatus)
    const pick = (s: StatusRow | null) =>
      s && {
        limit_requests: s.limit_requests,
        remaining_requests: s.remaining_requests,
        reset_requests_at: s.reset_requests_at,
        last_ok_at: s.last_ok_at,
        last_error_at: s.last_error_at,
        last_error: s.last_error,
        updated_at: s.updated_at,
      }

    return NextResponse.json({
      configured: true,
      answering: down && hasFallback ? 'fallback' : 'primary',
      primary: {
        provider: cfg.provider,
        label: label(cfg.provider),
        model: cfg.model,
        replies_24h: count(cfg.provider, cfg.model),
        status: pick(primaryStatus),
        down,
      },
      fallback: hasFallback
        ? {
            provider: cfg.fallback_provider,
            label: label(cfg.fallback_provider),
            model: cfg.fallback_model,
            replies_24h: count(cfg.fallback_provider, cfg.fallback_model),
            status: pick(find(cfg.fallback_provider, cfg.fallback_model)),
          }
        : null,
      last_reply: usage[0] ? { label: label(usage[0].provider), model: usage[0].model, at: usage[0].created_at } : null,
    })
  } catch (err) {
    return toErrorResponse(err)
  }
}
