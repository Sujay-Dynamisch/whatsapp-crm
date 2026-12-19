"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useAuth } from "@/hooks/use-auth";
import { LogOut, Menu, PhoneCall, Settings as SettingsIcon, User, CalendarPlus } from "lucide-react";
import { useOpenCallbacks } from "@/hooks/use-open-callbacks";
import {
  Avatar,
  AvatarFallback,
  AvatarImage,
} from "@/components/ui/avatar";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ModeToggle } from "@/components/layout/mode-toggle";
import { WhatsAppAlertPills } from "@/components/layout/whatsapp-banner";

const pageTitles: Record<string, string> = {
  "/dashboard": "dashboard",
  "/inbox": "inbox",
  "/notifications": "notifications",
  "/callbacks": "callbacks",
  "/payments": "payments",
  "/conversions": "conversions",
  "/webinars": "webinars",
  "/failed-messages": "failedMessages",
  "/contacts": "contacts",
  "/pipelines": "pipelines",
  "/broadcasts": "broadcasts",
  "/automations": "automations",
  "/settings": "settings",
};

function getPageTitleKey(pathname: string): string {
  if (pageTitles[pathname]) return pageTitles[pathname];
  const match = Object.entries(pageTitles).find(([path]) =>
    pathname.startsWith(path),
  );
  return match ? match[1] : "dashboard";
}

interface HeaderProps {
  /** Wired to the shell's drawer state. Used only on mobile — the
   *  hamburger button is hidden on lg+. */
  onOpenSidebar?: () => void;
}

import { useTranslations } from "next-intl";
import { useWebinarGap } from "@/hooks/use-webinar-gap";

export function Header({ onOpenSidebar }: HeaderProps) {
  const t = useTranslations("Header");
  const pathname = usePathname();
  const { profile, signOut, hasFeature, can } = useAuth();
  const titleKey = getPageTitleKey(pathname);
  // Caller management (086): customer-requested callbacks waiting —
  // the caller's own (RLS), or the whole account for owners/admins.
  const showPriority = hasFeature("caller_management") && hasFeature("callbacks") && can("callbacks");
  const priority = useOpenCallbacks(showPriority, { priorityOnly: true });
  // Webinar Schedule: "add the next session" warning (admins — webinars access).
  const gap = useWebinarGap(hasFeature("webinar_schedule") && can("webinars"));

  const initial =
    profile?.full_name?.charAt(0)?.toUpperCase() ??
    profile?.email?.charAt(0)?.toUpperCase() ??
    "U";

  return (
    <header className="flex h-14 shrink-0 items-center justify-between gap-3 border-b border-border bg-background px-4 lg:px-6">
      <div className="flex min-w-0 items-center gap-2">
        {/* Hamburger — mobile only. 44×44 hit target per Apple HIG. */}
        <button
          type="button"
          onClick={onOpenSidebar}
          aria-label={t("openMenu")}
          className="flex h-10 w-10 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:hidden"
        >
          <Menu className="h-5 w-5" />
        </button>
        <h1 className="truncate text-base font-semibold text-foreground sm:text-lg">
          {t(titleKey as string)}
        </h1>
        {showPriority && (
          <Link
            href="/callbacks"
            title="Customers who asked for a call"
            className={
              priority > 0
                ? "ml-2 flex shrink-0 items-center gap-1.5 rounded-full bg-amber-500 px-2.5 py-1 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-amber-500/90"
                : "ml-2 hidden shrink-0 items-center gap-1.5 rounded-full border border-border px-2.5 py-1 text-xs text-muted-foreground transition-colors hover:bg-muted sm:flex"
            }
          >
            <span className="relative flex size-2">
              {priority > 0 && <span className="absolute inline-flex size-full animate-ping rounded-full bg-white/80" />}
              <span className={priority > 0 ? "relative inline-flex size-2 rounded-full bg-white" : "relative inline-flex size-2 rounded-full bg-emerald-500"} />
            </span>
            <PhoneCall className="size-3.5" />
            {priority > 0 ? `${priority} priority callback${priority === 1 ? "" : "s"}` : "No priority callbacks"}
          </Link>
        )}
        {/* Admins: WhatsApp token expired / expiring, Meta payment due (118). */}
        <WhatsAppAlertPills />
        {/* Admins: the next webinar session isn't scheduled yet / leads are waiting for one. */}
        {gap && (gap.nextDayMissing || gap.queued > 0) && (
          <Link
            href="/webinars"
            title="Leads registering now need a session to be booked into"
            className="ml-2 flex shrink-0 items-center gap-1.5 rounded-full bg-red-500 px-2.5 py-1 text-xs font-semibold text-white shadow-sm transition-colors hover:bg-red-500/90"
          >
            <span className="relative flex size-2">
              <span className="absolute inline-flex size-full animate-ping rounded-full bg-white/80" />
              <span className="relative inline-flex size-2 rounded-full bg-white" />
            </span>
            <CalendarPlus className="size-3.5" />
            {gap.queued > 0
              ? `${gap.queued} waiting — add the next session`
              : "Add the next webinar session"}
          </Link>
        )}
      </div>

      <div className="flex items-center gap-1 sm:gap-2">
        <ModeToggle />

        <DropdownMenu>
        <DropdownMenuTrigger
          className="flex items-center gap-2 rounded-md px-1 py-1 transition-colors hover:bg-muted/70 focus:bg-muted/70 focus:outline-none data-popup-open:bg-muted/70 sm:gap-3 sm:pl-1 sm:pr-3"
          aria-label={t("openAccountMenu")}
        >
          <Avatar className="size-8">
            {profile?.avatar_url ? (
              <AvatarImage
                src={profile.avatar_url}
                alt={profile.full_name ?? t("defaultAvatar")}
              />
            ) : null}
            <AvatarFallback className="bg-primary/10 text-sm font-medium text-primary">
              {initial}
            </AvatarFallback>
          </Avatar>
          <span className="hidden text-sm font-medium text-foreground sm:inline">
            {profile?.full_name ?? t("defaultUser")}
          </span>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          sideOffset={6}
          className="min-w-56 bg-popover text-popover-foreground ring-border"
        >
          <div className="px-2 py-1.5">
            <p className="truncate text-sm font-medium text-foreground">
              {profile?.full_name ?? t("defaultUser")}
            </p>
            <p className="truncate text-xs text-muted-foreground">
              {profile?.email ?? ""}
            </p>
          </div>
          <DropdownMenuSeparator className="bg-border" />
          <DropdownMenuItem
            render={
              <Link
                href="/settings?tab=profile"
                className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
              />
            }
          >
            <User className="size-4" />
            {t("menuProfile")}
          </DropdownMenuItem>
          <DropdownMenuItem
            render={
              <Link
                href="/settings?tab=whatsapp"
                className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
              />
            }
          >
            <SettingsIcon className="size-4" />
            {t("menuSettings")}
          </DropdownMenuItem>
          <DropdownMenuSeparator className="bg-border" />
          <DropdownMenuItem
            onClick={signOut}
            className="text-popover-foreground focus:bg-accent focus:text-accent-foreground"
          >
            <LogOut className="size-4" />
            {t("menuSignOut")}
          </DropdownMenuItem>
        </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
