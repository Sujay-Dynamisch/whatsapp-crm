"use client";

import { Suspense, useState } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import Image from "next/image";
import { useTranslations } from "next-intl";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Mail,
  Lock,
  Eye,
  EyeOff,
  UsersRound,
  ShieldCheck,
  Loader2,
} from "lucide-react";

export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageInner />
    </Suspense>
  );
}

function LoginPageInner() {
  const searchParams = useSearchParams();
  const inviteToken = searchParams.get("invite");
  const t = useTranslations("LoginPage");
  // Set by /auth/callback when an emailed link (confirmation, password
  // reset) could not be turned into a session — see src/lib/auth/callback.ts.
  const linkError = searchParams.get("error");
  const linkErrorMessage =
    linkError === "link_expired"
      ? t("linkExpired")
      : linkError === "link_invalid"
        ? t("linkInvalid")
        : searchParams.get("expired") === "1"
          ? t("sessionExpired") // 30-day session limit (src/lib/auth/session-policy.ts)
          : null;

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const supabase = createClient();

  const isAdmin = email.trim().toLowerCase() === "admin@gmail.com";

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error } = await supabase.auth.signInWithPassword({
      email,
      password,
    });

    if (error) {
      setError(error.message);
      setLoading(false);
      return;
    }

    const destination = inviteToken
      ? `/join/${encodeURIComponent(inviteToken)}`
      : isAdmin
      ? "/admin"
      : "/dashboard";
    window.location.href = destination;
  };

  return (
    <div className="lp-auth relative flex min-h-dvh items-center justify-center overflow-hidden bg-[#f5f7f2] px-4 py-8 text-[#1b2a20] selection:bg-emerald-200 selection:text-emerald-950 sm:px-6 sm:py-12">
      <div className="pointer-events-none absolute -top-48 left-1/3 h-[34rem] w-[34rem] rounded-full bg-[#dcefdc]/70 blur-[100px]" />
      <div className="pointer-events-none absolute -right-40 bottom-[-12rem] h-[32rem] w-[32rem] rounded-full bg-[#e7e4f4]/70 blur-[110px]" />
      <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(#49634d0a_1px,transparent_1px)] [background-size:24px_24px]" />

      <div className="relative mx-auto grid w-full max-w-5xl items-center gap-8 lg:grid-cols-[1fr_440px] lg:gap-16">
        <section className="hidden max-w-xl lg:block">
          <Link href="/" className="inline-flex items-center gap-3 rounded-full border border-[#dce5da] bg-white/70 px-3 py-2 text-sm font-semibold text-[#24372a] shadow-sm transition hover:bg-white">
            <Image src="/logo.png" alt="" width={30} height={30} className="h-7 w-7 object-contain" />
            Flowza
            <span className="text-[#a0aaa1]">/</span>
            <span className="font-medium text-[#748176]">Workspace</span>
          </Link>
          <p className="mt-12 text-xs font-semibold uppercase tracking-[.18em] text-emerald-800">Customer conversations, in motion</p>
          <h1 className="mt-4 text-5xl font-semibold leading-[1.08] tracking-[-.055em] text-[#1a2a20] xl:text-6xl">
            Your team’s work,<br />all in one place.
          </h1>
          <p className="mt-5 max-w-md text-base leading-7 text-[#68766b]">
            Pick up conversations, follow-ups and customer context right where your team left them.
          </p>
          <div className="mt-9 flex items-center gap-3 text-sm text-[#526255]">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-white text-emerald-800 shadow-sm ring-1 ring-[#e1e9df]"><ShieldCheck className="h-4 w-4" /></span>
            Built for calm, clear customer follow-through
          </div>
        </section>

      <Card className="relative mx-auto w-full max-w-[440px] rounded-[1.75rem] border border-[#e3e9e1] bg-white/95 shadow-[0_24px_80px_rgba(31,50,35,.12)] backdrop-blur-xl sm:p-2 lg:mx-0">

        <CardHeader className="items-center pb-6 text-center">
          {/* Logo Badge Container */}
          <div className="relative mb-3 flex h-14 w-14 items-center justify-center rounded-2xl border border-[#cfe5d2] bg-gradient-to-b from-[#e9f7ea] to-[#f5faf3] shadow-[0_8px_24px_rgba(34,110,54,.1)] transition-transform hover:scale-105">
            {inviteToken ? (
              <UsersRound className="h-7 w-7 text-primary" />
            ) : (
              <Image
                src="/logo.png"
                alt="Flowza"
                width={56}
                height={56}
                className="h-9 w-9 object-contain drop-shadow"
                priority
              />
            )}
            <span className="absolute -bottom-1 -right-1 flex h-4 w-4 items-center justify-center rounded-full bg-emerald-600 text-[9px] font-bold text-white ring-2 ring-white">
              ✓
            </span>
          </div>

          <CardTitle className="text-2xl font-semibold tracking-[-.04em] text-[#1d2b21] sm:text-[28px]">
            {inviteToken ? t("titleAccept") : t("titleWelcome")}
          </CardTitle>

          <CardDescription className="mt-1 text-sm text-[#78847a]">
            {inviteToken ? t("descAccept") : t("descWelcome")}
          </CardDescription>
        </CardHeader>

        <CardContent className="pt-0">
          <form onSubmit={handleLogin} className="flex flex-col gap-4">
            {linkErrorMessage && !error && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {linkErrorMessage}
              </div>
            )}
            {error && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 animate-in fade-in zoom-in-95">
                {error}
              </div>
            )}

            {/* Email Field */}
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="email"
                className="text-[11px] font-semibold uppercase tracking-[.12em] text-[#657268]"
              >
                {t("emailLabel")}
              </Label>
              <div className="relative">
                <Mail className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="email"
                  type="email"
                  placeholder={t("emailPlaceholder")}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  required
                  autoComplete="email"
                  className="h-12 rounded-xl border-[#dfe6dd] bg-[#f9faf7] pl-10 text-[#1d2b21] placeholder:text-[#9aa49b] transition-all focus-visible:border-emerald-600 focus-visible:ring-emerald-600/20 dark:!bg-[#f9faf7]"
                />
              </div>
            </div>

            {/* Password Field */}
            <div className="flex flex-col gap-1.5">
              <Label
                htmlFor="password"
                className="text-[11px] font-semibold uppercase tracking-[.12em] text-[#657268]"
              >
                {t("passwordLabel")}
              </Label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="password"
                  type={showPassword ? "text" : "password"}
                  placeholder={t("passwordPlaceholder")}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  autoComplete="current-password"
                  className="h-12 rounded-xl border-[#dfe6dd] bg-[#f9faf7] pl-10 pr-10 text-[#1d2b21] placeholder:text-[#9aa49b] transition-all focus-visible:border-emerald-600 focus-visible:ring-emerald-600/20 dark:!bg-[#f9faf7]"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword(!showPassword)}
                  className="absolute right-3.5 top-1/2 -translate-y-1/2 text-[#849087] transition-colors hover:text-[#24372a]"
                  tabIndex={-1}
                  aria-label={showPassword ? "Hide password" : "Show password"}
                >
                  {showPassword ? (
                    <EyeOff className="h-4 w-4" />
                  ) : (
                    <Eye className="h-4 w-4" />
                  )}
                </button>
              </div>
              {/* Below the input so Tab goes email -> password -> link. */}
              <Link
                href="/forgot-password"
                className="self-end text-xs font-semibold text-emerald-800 transition-colors hover:text-emerald-950"
              >
                {t("forgotPassword")}
              </Link>
            </div>

            {isAdmin && (
              <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-2.5 text-xs text-emerald-900 animate-in fade-in slide-in-from-top-1">
                <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
                <span>
                  <strong>System Administrator mode:</strong> Logging in will open the separate <strong>Admin Portal</strong>.
                </span>
              </div>
            )}

            {/* Sign In CTA Button */}
            <Button
              type="submit"
              disabled={loading}
              className="mt-2 h-12 w-full rounded-xl bg-[#1c3b27] text-sm font-semibold text-white shadow-[0_8px_18px_rgba(28,59,39,.18)] transition-all hover:-translate-y-0.5 hover:bg-[#285438] active:translate-y-0 disabled:opacity-50"
            >
              {loading ? (
                <div className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin" />
                  <span>{t("signingIn")}</span>
                </div>
              ) : isAdmin ? (
                <span>Open Admin Portal</span>
              ) : (
                <span>{t("signIn")}</span>
              )}
            </Button>
          </form>

          {/* Trust Security Footer Notice (Create Account option is hidden) */}
          <div className="mt-6 flex items-center justify-center gap-2 border-t border-[#edf0eb] pt-4 text-xs text-[#829086]">
            <ShieldCheck className="h-3.5 w-3.5 text-emerald-700" />
            <span>Secure WhatsApp CRM Workspace</span>
          </div>
        </CardContent>
      </Card>
      </div>
    </div>
  );
}
