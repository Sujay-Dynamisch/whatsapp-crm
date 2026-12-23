import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { featureDisabledBody, featureForPath, isFeatureEnabled } from '@/lib/features'
import { accessVerdict, areaForPath, isCallerPlaygroundPath, parseAccess } from '@/lib/auth/permissions'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value, options }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()

  // getUser() transparently refreshes an expired access token, which
  // ROTATES the refresh token and writes the new cookies onto
  // `supabaseResponse` via setAll() above. Any response we return in
  // place of `supabaseResponse` (every redirect / JSON branch below)
  // is a fresh object that does NOT carry those Set-Cookie headers, so
  // the rotated token never reaches the browser. The next request then
  // replays the old, now-consumed refresh token, the refresh fails, and
  // the session wedges — the user gets a broken reload after idling and
  // can only recover by manually clearing cookies (issue #288). Copy the
  // refreshed cookies onto whatever response we hand back to fix that.
  const withRefreshedCookies = <T extends NextResponse>(response: T): T => {
    supabaseResponse.cookies.getAll().forEach((cookie) => {
      response.cookies.set(cookie)
    })
    return response
  }

  // Root page - redirect admin to /admin and regular users to /dashboard
  // Signed-in users go straight to the app; visitors see the landing page.
  if (request.nextUrl.pathname === '/' && user) {
    const url = request.nextUrl.clone()
    if (user?.email?.toLowerCase() === 'admin@gmail.com') {
      url.pathname = '/admin'
    } else {
      url.pathname = '/dashboard'
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Auth pages - redirect to admin or dashboard if already logged in.
  // Exception: when an invite token is in the query string we
  // send the already-signed-in user to /join/<token> instead so
  // they can accept the invitation in one click.
  if (user && (
    request.nextUrl.pathname === '/login' ||
    request.nextUrl.pathname === '/signup' ||
    request.nextUrl.pathname === '/forgot-password'
  )) {
    const url = request.nextUrl.clone()
    const inviteToken = request.nextUrl.searchParams.get('invite')
    if (
      inviteToken &&
      (request.nextUrl.pathname === '/login' ||
        request.nextUrl.pathname === '/signup')
    ) {
      url.pathname = `/join/${encodeURIComponent(inviteToken)}`
      url.search = ''
    } else if (user.email?.toLowerCase() === 'admin@gmail.com') {
      url.pathname = '/admin'
      url.search = ''
    } else {
      url.pathname = '/dashboard'
      url.search = ''
    }
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // Protected pages - redirect to login if not authenticated
  // Every top-level route under src/app/(app)/(dashboard)/ belongs here —
  // middleware.test.ts reads that directory and fails on a missing one.
  const protectedPaths = [
    '/dashboard', '/inbox', '/contacts', '/pipelines', '/broadcasts', '/automations', '/flows', '/agents',
    '/notifications', '/settings', '/admin', '/journeys', '/button-clicks', '/callbacks', '/payments',
    '/failed-messages', '/carousels', '/callers', '/webinars', '/conversions', '/funnel', '/message-costs', '/caller-report',
  ]
  if (!user && protectedPaths.some(path => request.nextUrl.pathname.startsWith(path))) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return withRefreshedCookies(NextResponse.redirect(url))
  }

  // API routes that need auth (not webhooks or public bootstrap)
  if (
    !user &&
    (
      (request.nextUrl.pathname.startsWith('/api/whatsapp/') && !request.nextUrl.pathname.includes('/webhook')) ||
      (request.nextUrl.pathname.startsWith('/api/admin/') && !request.nextUrl.pathname.startsWith('/api/admin/bootstrap'))
    )
  ) {
    return withRefreshedCookies(
      NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    )
  }

  // Feature entitlements (migration 045): pages and APIs of a feature
  // the system admin switched off for this account. Only gated paths
  // pay for the lookup. Fails open on a lookup error — the database
  // policies and the background workers enforce the same rule, so an
  // outage here can't unlock writes.
  const feature = user ? featureForPath(request.nextUrl.pathname) : null
  if (feature) {
    const { data: disabled, error } = await supabase.rpc('my_disabled_features')
    if (error) {
      console.error('[middleware] feature lookup failed:', error.message)
    } else if (!isFeatureEnabled(disabled as string[] | null, feature)) {
      if (request.nextUrl.pathname.startsWith('/api/')) {
        return withRefreshedCookies(
          NextResponse.json(featureDisabledBody(feature), { status: 403 })
        )
      }
      const url = request.nextUrl.clone()
      url.pathname = '/dashboard'
      url.search = `?feature_disabled=${feature}`
      return withRefreshedCookies(NextResponse.redirect(url))
    }
  }

  // Custom roles (migration 062): None → blocked, View → no API writes.
  const area = user ? areaForPath(request.nextUrl.pathname) : null
  if (area) {
    const { data: access, error } = await supabase.rpc('my_permissions')
    if (error) {
      // Before 062 (or a lookup hiccup) the database policies still apply.
      if (!/my_permissions/.test(error.message)) console.error('[middleware] permission lookup failed:', error.message)
    } else {
      let verdict = accessVerdict(parseAccess(access), request.nextUrl.pathname, request.method)
      // Callers may use the AI Playground even when their role hides AI.
      if (!verdict.ok && isCallerPlaygroundPath(request.nextUrl.pathname)) {
        const { data: scoped } = await supabase.rpc('my_caller_restricted')
        if (scoped === true) verdict = { ok: true }
      }
      if (!verdict.ok) {
        if (request.nextUrl.pathname.startsWith('/api/')) {
          return withRefreshedCookies(
            NextResponse.json(
              {
                error:
                  verdict.reason === 'view_only'
                    ? 'Your role can only view this — ask an admin for edit access'
                    : 'Your role does not have access to this',
                code: verdict.reason,
                area: verdict.area,
              },
              { status: 403 }
            )
          )
        }
        const url = request.nextUrl.clone()
        url.pathname = '/dashboard'
        url.search = `?no_access=${verdict.area}`
        return withRefreshedCookies(NextResponse.redirect(url))
      }
    }
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
