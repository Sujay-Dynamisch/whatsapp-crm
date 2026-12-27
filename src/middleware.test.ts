import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

// --- Scenario knobs the mock reads -----------------------------------------
// `mockUser`         — what getClaims() resolves to (a refreshed session ⇒ user,
//                      or null for the logged-out path).
// `refreshedCookies` — cookies Supabase writes via setAll() during getClaims(),
//                      i.e. the freshly *rotated* auth token. The whole point
//                      of the test is that these must survive onto whatever
//                      response the middleware returns — including redirects.
let mockUser: { id: string } | null = null;
// `authError` — the error getClaims() returns alongside a null user.
let authError: { name?: string; status?: number; message: string } | null = null;
// `revoked` — signed out on another device: the token still verifies, the login is gone.
let revoked = false;
let signOuts = 0;
let refreshedCookies: Array<{
  name: string;
  value: string;
  options: Record<string, unknown>;
}> = [];

// `rpcResult` — what my_disabled_features() resolves to.
let rpcResult: { data: string[] | null; error: { message: string } | null } = {
  data: [],
  error: null,
};
const rpcCalls: string[] = [];
// `permResult` — what my_permissions() resolves to (migration 062).
let permResult: { data: unknown; error: { message: string } | null } = { data: null, error: null };

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    opts: {
      cookies: { setAll: (c: typeof refreshedCookies) => void };
    },
  ) => ({
    // my_disabled_features() — migration 045's request gate.
    rpc: (fn: string) => {
      rpcCalls.push(fn);
      return Promise.resolve(fn === "my_permissions" ? permResult : rpcResult);
    },
    auth: {
      // Mirrors real auth-js: an expired access token is transparently
      // refreshed inside getClaims(), which rotates the refresh token and
      // pushes the new cookies through setAll() before resolving.
      getClaims: async () => {
        if (refreshedCookies.length) opts.cookies.setAll(refreshedCookies);
        return { data: mockUser ? { claims: { sub: mockUser.id } } : null, error: mockUser ? null : authError };
      },
      getUser: async () => ({ data: { user: revoked ? null : mockUser }, error: revoked ? { name: "AuthApiError", status: 403, message: "session_not_found" } : null }),
      signOut: async () => {
        signOuts++;
        opts.cookies.setAll([{ name: "sb-test-auth-token", value: "", options: { path: "/", maxAge: 0 } }]);
        return { error: null };
      },
    },
  }),
}));

// Imported after the mock is registered.
const { middleware } = await import("./middleware");
const { forgetAll } = await import("./lib/auth/short-memory");

beforeEach(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  forgetAll();
  revoked = false;
  mockUser = null;
  authError = null;
  signOuts = 0;
  refreshedCookies = [];
  rpcResult = { data: [], error: null };
  permResult = { data: null, error: null };
  rpcCalls.length = 0;
});

afterEach(() => vi.clearAllMocks());

const ROTATED = {
  name: "sb-test-auth-token",
  value: "rotated-refresh-token",
  options: { path: "/", httpOnly: true },
};

describe("middleware — refreshed auth cookies survive redirects", () => {
  it("carries the rotated token when redirecting a signed-in user off /login", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/login"),
    );

    // Redirect to /dashboard…
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/dashboard");
    // …and the rotated cookie MUST ride along, otherwise the browser keeps
    // replaying the now-consumed refresh token and the session wedges until
    // the user manually clears cookies.
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("carries the rotated token when redirecting an unauth user to /login", async () => {
    mockUser = null;
    // Even on the logged-out path getClaims() may emit cookie writes (e.g.
    // clearing a dead session); those must not be dropped on the redirect.
    refreshedCookies = [{ ...ROTATED, value: "cleared" }];

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toContain("/login");
    expect(res.cookies.get(ROTATED.name)?.value).toBe("cleared");
  });

  it("sends a login that was ended on another device to /login", async () => {
    mockUser = { id: "user-1" };
    revoked = true;
    const res = await middleware(new NextRequest("https://app.test/dashboard"));
    expect(res.headers.get("location")).toContain("/login");
  });

  it("redirects a signed-in user with an invite token to /join/<token>", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/login?invite=abc123"),
    );

    expect(res.headers.get("location")).toContain("/join/abc123");
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });

  it("passes through (no redirect) for a signed-in user on a protected page", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];

    const res = await middleware(
      new NextRequest("https://app.test/dashboard"),
    );

    // No redirect — the normal NextResponse.next() already carries cookies.
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });
});

describe("middleware — account feature entitlements (migration 045)", () => {
  const run = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
    middleware(new NextRequest(`https://app.test${path}`, init));

  it("redirects a page of a switched-off feature to the dashboard with a reason", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["pipelines"], error: null };

    const res = await run("/pipelines");
    expect(res.status).toBe(307);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/dashboard");
    expect(location.searchParams.get("feature_disabled")).toBe("pipelines");
  });

  it("answers 403 JSON for an API of a switched-off feature", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["broadcasts"], error: null };

    const res = await run("/api/whatsapp/broadcast", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: "feature_disabled", feature: "broadcasts" });
  });

  it("blocks dependants with their parent (scheduling under broadcasts)", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["broadcasts"], error: null };

    const res = await run("/api/whatsapp/broadcast/abc/schedule", { method: "POST" });
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ feature: "broadcast_scheduling" });
  });

  it("lets enabled features through untouched", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["flows"], error: null };

    const res = await run("/broadcasts");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("does not look features up for ungated paths", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["pipelines", "broadcasts"], error: null };

    const res = await run("/inbox");
    expect(res.status).toBe(200);
    expect(rpcCalls).not.toContain("my_disabled_features");
  });

  it("does not look features up for signed-out requests (auth redirect wins)", async () => {
    rpcResult = { data: ["pipelines"], error: null };
    const res = await run("/pipelines");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
    expect(rpcCalls).toEqual([]);
  });

  it("fails open on a lookup error (database policies and workers still enforce)", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: null, error: { message: "timeout" } };
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await run("/pipelines");
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  it("carries rotated auth cookies on the feature redirect too", async () => {
    mockUser = { id: "user-1" };
    refreshedCookies = [ROTATED];
    rpcResult = { data: ["ai_agents"], error: null };

    const res = await run("/agents");
    expect(res.status).toBe(307);
    expect(res.cookies.get(ROTATED.name)?.value).toBe(ROTATED.value);
  });
});

describe("middleware — button analytics gate (migration 046)", () => {
  it("redirects the Button Clicks tab and 403s its API when switched off", async () => {
    mockUser = { id: "user-1" };
    rpcResult = { data: ["button_analytics"], error: null };

    const page = await middleware(new NextRequest("https://app.test/button-clicks"));
    expect(new URL(page.headers.get("location")!).searchParams.get("feature_disabled")).toBe(
      "button_analytics",
    );
    const api = await middleware(new NextRequest("https://app.test/api/button-clicks"));
    expect(api.status).toBe(403);
  });
});

describe("middleware — custom role permissions (migration 062)", () => {
  const run = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
    middleware(new NextRequest(`https://app.test${path}`, init));
  const role = (permissions: Record<string, string>) => ({
    data: { custom_role_id: "r1", name: "Sales agent", base_role: "agent", permissions },
    error: null,
  });

  it("members without a custom role are not restricted", async () => {
    mockUser = { id: "user-1" };
    permResult = { data: null, error: null };
    expect((await run("/broadcasts")).status).toBe(200);
    expect((await run("/api/contacts", { method: "POST" })).status).toBe(200);
  });

  it("None: the page redirects to the dashboard with the area; the API answers 403", async () => {
    mockUser = { id: "user-1" };
    permResult = role({ inbox: "edit", broadcasts: "none" });
    const page = await run("/broadcasts");
    expect(page.status).toBe(307);
    expect(new URL(page.headers.get("location")!).searchParams.get("no_access")).toBe("broadcasts");
    const api = await run("/api/whatsapp/broadcast/abc", { method: "GET" });
    expect(api.status).toBe(403);
    expect(await api.json()).toMatchObject({ code: "no_access", area: "broadcasts" });
  });

  it("View: pages and reads work, writes answer 403 (read-like POSTs allowed)", async () => {
    mockUser = { id: "user-1" };
    permResult = role({ contacts: "view", inbox: "view" });
    expect((await run("/contacts")).status).toBe(200);
    expect((await run("/api/contacts")).status).toBe(200);
    const write = await run("/api/contacts", { method: "POST" });
    expect(write.status).toBe(403);
    expect(await write.json()).toMatchObject({ code: "view_only", area: "contacts" });
    expect((await run("/api/messages/translate", { method: "POST" })).status).toBe(200);
  });

  it("an area missing from the role counts as None", async () => {
    mockUser = { id: "user-1" };
    permResult = role({ inbox: "edit" });
    expect((await run("/journeys")).status).toBe(307);
  });

  it("ungated paths (dashboard, cron, webhooks) never look permissions up", async () => {
    mockUser = { id: "user-1" };
    permResult = role({});
    expect((await run("/dashboard")).status).toBe(200);
    expect((await run("/api/journeys/hooks/tok", { method: "POST" })).status).toBe(200);
    expect(rpcCalls).not.toContain("my_permissions");
  });

  it("fails open on a lookup error (database policies still enforce)", async () => {
    mockUser = { id: "user-1" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    permResult = { data: null, error: { message: "boom" } };
    expect((await run("/broadcasts")).status).toBe(200);
  });
});

describe("middleware — landing page at /", () => {
  const run = (path: string) => middleware(new NextRequest(`https://app.test${path}`));

  it("visitors see the landing page", async () => {
    mockUser = null;
    const res = await run("/");
    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  it("signed-in users go to the dashboard", async () => {
    mockUser = { id: "user-1" };
    const res = await run("/");
    expect(new URL(res.headers.get("location")!).pathname).toBe("/dashboard");
  });
});

describe("middleware — every dashboard route requires a session", () => {
  // Read the route group rather than hard-coding a list, so a new page added
  // under src/app/(app)/(dashboard)/ fails here until it is added to
  // protectedPaths. /flows, /agents and /notifications were missed that way
  // and rendered a broken page to signed-out visitors instead of redirecting.
  const dashboardRoutes = readdirSync(join(__dirname, "app", "(app)", "(dashboard)"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => `/${entry.name}`);

  it("finds the dashboard route group", () => {
    expect(dashboardRoutes).toContain("/dashboard");
  });

  it.each(dashboardRoutes)("redirects a signed-out visitor from %s to /login", async (route) => {
    mockUser = null;

    const res = await middleware(new NextRequest(`https://app.test${route}`));

    expect(res.status).toBe(307);
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });
});

describe("middleware — session lifetime (until sign-out, max 30 days)", () => {
  const DAY = 864e5;
  const req = (path: string, cookies: Record<string, string> = {}) => {
    const r = new NextRequest(`https://app.test${path}`);
    for (const [k, v] of Object.entries(cookies)) r.cookies.set(k, v);
    return r;
  };

  it("a Supabase outage (5xx / network) with a session cookie is NOT a sign-out", async () => {
    for (const err of [
      { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" },
      { name: "AuthApiError", status: 503, message: "upstream" },
      { name: "AuthApiError", status: 429, message: "rate limited" },
    ]) {
      authError = err;
      const res = await middleware(req("/dashboard", { "sb-test-auth-token": "x" }));
      expect(res.headers.get("location"), err.message).toBeNull();
      expect(res.status).toBe(200);
      const api = await middleware(req("/api/whatsapp/send", { "sb-test-auth-token": "x" }));
      expect(api.status, err.message).toBe(200);
    }
  });

  it("an invalid / expired session still goes to /login", async () => {
    authError = { name: "AuthApiError", status: 400, message: "Invalid Refresh Token: Refresh Token Not Found" };
    const res = await middleware(req("/dashboard", { "sb-test-auth-token": "x" }));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("an outage without any session cookie still goes to /login", async () => {
    authError = { name: "AuthRetryableFetchError", status: 0, message: "fetch failed" };
    const res = await middleware(req("/dashboard"));
    expect(new URL(res.headers.get("location")!).pathname).toBe("/login");
  });

  it("first signed-in request marks the session start (httpOnly)", async () => {
    mockUser = { id: "user-1" };
    const res = await middleware(req("/dashboard"));
    const c = res.cookies.get("wa_session_start");
    expect(c?.value).toMatch(/^user-1\.\d+$/);
    expect(c?.httpOnly).toBe(true);
  });

  it("29 days in → still signed in, no sign-out", async () => {
    mockUser = { id: "user-1" };
    const res = await middleware(req("/inbox", { wa_session_start: `user-1.${Date.now() - 29 * DAY}` }));
    expect(res.headers.get("location")).toBeNull();
    expect(signOuts).toBe(0);
  });

  it("over 30 days → signed out, sent to /login?expired=1 (APIs answer 401)", async () => {
    mockUser = { id: "user-1" };
    const res = await middleware(req("/inbox", { wa_session_start: `user-1.${Date.now() - 31 * DAY}` }));
    const loc = new URL(res.headers.get("location")!);
    expect(loc.pathname).toBe("/login");
    expect(loc.searchParams.get("expired")).toBe("1");
    expect(signOuts).toBe(1);
    expect(res.cookies.get("wa_session_start")?.value).toBe("");
    mockUser = { id: "user-1" };
    const api = await middleware(req("/api/contacts", { wa_session_start: `user-1.${Date.now() - 31 * DAY}` }));
    expect(api.status).toBe(401);
  });

  it("another user signing in on the same browser starts a fresh 30 days", async () => {
    mockUser = { id: "user-2" };
    const res = await middleware(req("/dashboard", { wa_session_start: `user-1.${Date.now() - 31 * DAY}` }));
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("wa_session_start")?.value).toMatch(/^user-2\./);
  });

  it("signed out → the leftover start mark is removed", async () => {
    mockUser = null;
    const res = await middleware(req("/login", { wa_session_start: `user-1.${Date.now() - DAY}` }));
    expect(res.cookies.get("wa_session_start")?.value).toBe("");
  });
});
