// Pure helpers for the AI Agents "which model is answering" card (migration 120).

export interface StatusRow {
  provider: string
  model: string
  limit_requests: number | null
  remaining_requests: number | null
  reset_requests_at: string | null
  last_ok_at: string | null
  last_error_at: string | null
  last_error: string | null
  updated_at: string
}

/** Out of free requests until the reset, or its last call failed (and none succeeded since). */
export function primaryIsDown(s: StatusRow | null, now: Date = new Date()): boolean {
  if (!s) return false
  if (s.remaining_requests === 0 && s.reset_requests_at && new Date(s.reset_requests_at) > now) return true
  if (s.last_error_at && (!s.last_ok_at || s.last_error_at > s.last_ok_at)) {
    // A failure older than the reset time no longer counts.
    return !(s.reset_requests_at && new Date(s.reset_requests_at) <= now)
  }
  return false
}
