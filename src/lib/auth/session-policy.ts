// ============================================================
// Session lifetime policy (all roles): a user stays signed in until they
// sign out, for at most SESSION_MAX_DAYS from the moment they signed in.
//
// Supabase keeps the session alive with rotating refresh tokens; the app
// records when this browser's session started in an httpOnly cookie
// (`<user id>.<epoch ms>`) and the middleware ends the session once it is
// older than the limit. Sign-out (or a different user) clears / restarts it.
// ============================================================

export const SESSION_MAX_DAYS = 30;
export const SESSION_START_COOKIE = 'wa_session_start';

const DAY_MS = 864e5;

export type SessionVerdict = 'ok' | 'start' | 'expired' | 'clear';

/**
 * What the middleware does with this request's session:
 *   start   — signed in, no (or another user's) start mark → set one now
 *   ok      — signed in, within the limit
 *   expired — signed in for longer than SESSION_MAX_DAYS → sign out
 *   clear   — signed out but a start mark is left → remove it
 */
export function sessionVerdict(userId: string | null, cookie: string | undefined, nowMs: number): SessionVerdict {
  if (!userId) return cookie ? 'clear' : 'ok';
  const [id, ts] = String(cookie ?? '').split('.');
  const started = Number(ts);
  if (id !== userId || !Number.isFinite(started) || started <= 0 || started > nowMs + 60_000) return 'start';
  return nowMs - started > SESSION_MAX_DAYS * DAY_MS ? 'expired' : 'ok';
}

export function sessionStartCookie(userId: string, nowMs: number) {
  return {
    name: SESSION_START_COOKIE,
    value: `${userId}.${nowMs}`,
    options: {
      path: '/',
      httpOnly: true,
      sameSite: 'lax' as const,
      secure: process.env.NODE_ENV === 'production',
      maxAge: (SESSION_MAX_DAYS + 1) * 86400,
    },
  };
}

/**
 * An auth check that failed for a reason other than "this session is
 * invalid": network error, timeout, Supabase 5xx or rate limit. The user
 * must not be signed out for these.
 */
export function isTransientAuthError(error: unknown): boolean {
  if (!error) return false;
  const e = error as { name?: string; status?: number };
  if (e.name === 'AuthRetryableFetchError') return true;
  if (typeof e.status !== 'number' || e.status === 0) return true; // no HTTP answer
  return e.status >= 500 || e.status === 429 || e.status === 408;
}

/** Does the request carry a Supabase session cookie (sb-<ref>-auth-token, maybe chunked)? */
export function hasAuthCookie(cookies: { name: string }[]): boolean {
  return cookies.some((c) => /^sb-.+-auth-token(\.\d+)?$/.test(c.name));
}
